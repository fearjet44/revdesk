import { randomBytes } from 'node:crypto'
import { appendFileSync, mkdirSync } from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import tls from 'node:tls'

export class MailError extends Error {}

export type MailProvider = 'sink' | 'smtp' | 'postmark' | 'resend' | 'none'

export type MailConfig = {
  provider: MailProvider
  from: string
  sinkPath: string | null
  smtp: {
    host: string
    port: number
    secure: boolean
    user: string
    pass: string
    rejectUnauthorized: boolean
  }
  postmark: {
    token: string
    stream: string
  }
  resend: {
    apiKey: string
  }
}

export type MailMessage = {
  to: string
  subject: string
  text: string
}

function parseBool(value: string | undefined, fallback: boolean): boolean {
  const raw = value?.trim().toLowerCase()
  if (!raw) return fallback
  if (raw === '1' || raw === 'true' || raw === 'yes' || raw === 'on') return true
  if (raw === '0' || raw === 'false' || raw === 'no' || raw === 'off') return false
  return fallback
}

export function loadMailConfig(): MailConfig {
  const sinkRaw = process.env.REVDESK_MAIL_SINK?.trim() || ''
  const fromRaw = process.env.MAIL_FROM?.trim() || ''
  const smtpHost = process.env.SMTP_HOST?.trim() || ''
  const smtpPortRaw = Number(process.env.SMTP_PORT?.trim() || '587')
  const smtpPort = Number.isFinite(smtpPortRaw) && smtpPortRaw > 0 ? smtpPortRaw : 587
  const smtpSecure = parseBool(process.env.SMTP_SECURE, smtpPort === 465)
  const smtpUser = process.env.SMTP_USER?.trim() || ''
  const smtpPass = process.env.SMTP_PASS ?? ''
  const rejectUnauthorized = parseBool(process.env.SMTP_TLS_REJECT_UNAUTHORIZED, true)
  const postmarkToken = process.env.POSTMARK_SERVER_TOKEN?.trim() || ''
  const postmarkStream = process.env.POSTMARK_MESSAGE_STREAM?.trim() || 'outbound'
  const resendKey = process.env.RESEND_API_KEY?.trim() || ''

  let provider: MailProvider = 'none'
  if (sinkRaw) {
    provider = 'sink'
  } else {
    const explicit = process.env.MAIL_PROVIDER?.trim().toLowerCase()
    if (explicit === 'smtp' || explicit === 'postmark' || explicit === 'resend') {
      provider = explicit
    } else if (smtpHost) {
      provider = 'smtp'
    } else if (postmarkToken) {
      provider = 'postmark'
    } else if (resendKey) {
      provider = 'resend'
    }
  }

  return {
    provider,
    from: fromRaw || (provider === 'sink' ? 'noreply@r4manuals.local' : ''),
    sinkPath: sinkRaw ? path.resolve(sinkRaw) : null,
    smtp: {
      host: smtpHost,
      port: smtpPort,
      secure: smtpSecure,
      user: smtpUser,
      pass: smtpPass,
      rejectUnauthorized,
    },
    postmark: {
      token: postmarkToken,
      stream: postmarkStream,
    },
    resend: {
      apiKey: resendKey,
    },
  }
}

export function isMailConfigured(cfg: MailConfig = loadMailConfig()): boolean {
  if (cfg.provider === 'sink') return Boolean(cfg.sinkPath)
  if (cfg.provider === 'smtp') return Boolean(cfg.from && cfg.smtp.host)
  if (cfg.provider === 'postmark') return Boolean(cfg.from && cfg.postmark.token)
  if (cfg.provider === 'resend') return Boolean(cfg.from && cfg.resend.apiKey)
  return false
}

function envelopeAddress(raw: string): string {
  const match = raw.match(/<([^<>\s]+@[^<>\s]+)>/)
  return (match ? match[1] : raw).trim()
}

function formatMessageData(from: string, message: MailMessage, messageId: string): string {
  const normalizedBody = message.text
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((line) => (line.startsWith('.') ? `.${line}` : line))
    .join('\r\n')
  const headers = [
    `From: ${from}`,
    `To: ${message.to}`,
    `Subject: ${message.subject.replace(/[\r\n]+/g, ' ').trim()}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: ${messageId}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: 8bit',
  ].join('\r\n')
  return `${headers}\r\n\r\n${normalizedBody}\r\n.\r\n`
}

type SmtpReply = { code: number; lines: string[] }

function createSmtpSession(socket: net.Socket | tls.TLSSocket) {
  let activeSocket: net.Socket | tls.TLSSocket = socket
  let buffer = ''
  let waitResolve: ((reply: SmtpReply) => void) | null = null
  let waitReject: ((err: Error) => void) | null = null
  const pendingReplies: SmtpReply[] = []
  let closedError: Error | null = null

  function flushLines() {
    const lines = buffer.split(/\r?\n/)
    buffer = lines.pop() ?? ''
    const currentLines: string[] = []
    for (const line of lines) {
      if (!line) continue
      currentLines.push(line)
      const match = line.match(/^(\d{3})([ -])(.*)$/)
      if (!match) continue
      if (match[2] === ' ') {
        const reply: SmtpReply = { code: Number(match[1]), lines: [...currentLines] }
        currentLines.length = 0
        if (waitResolve) {
          const resolve = waitResolve
          waitResolve = null
          waitReject = null
          resolve(reply)
        } else {
          pendingReplies.push(reply)
        }
      }
    }
    if (currentLines.length > 0) {
      buffer = currentLines.join('\n') + (buffer ? `\n${buffer}` : '')
    }
  }

  function attach(sock: net.Socket | tls.TLSSocket) {
    activeSocket = sock
    sock.setTimeout(15_000)
    sock.on('data', (chunk) => {
      buffer += chunk.toString('utf8')
      flushLines()
    })
    sock.on('timeout', () => {
      fail(new MailError('SMTP connection timed out'))
      sock.destroy()
    })
    sock.on('error', (err) => {
      fail(new MailError(`SMTP transport error: ${err.message}`))
    })
    sock.on('close', () => {
      fail(new MailError('SMTP connection closed unexpectedly'))
    })
  }

  function fail(err: Error) {
    closedError = err
    if (waitReject) {
      const reject = waitReject
      waitResolve = null
      waitReject = null
      reject(err)
    }
  }

  function nextReply(): Promise<SmtpReply> {
    if (pendingReplies.length > 0) {
      return Promise.resolve(pendingReplies.shift()!)
    }
    if (closedError) return Promise.reject(closedError)
    return new Promise((resolve, reject) => {
      waitResolve = resolve
      waitReject = reject
    })
  }

  async function command(line: string, expectedCodes: number[]): Promise<SmtpReply> {
    activeSocket.write(`${line}\r\n`)
    const reply = await nextReply()
    if (!expectedCodes.includes(reply.code)) {
      throw new MailError(`SMTP server rejected command (${reply.code})`)
    }
    return reply
  }

  function replaceWithTls(host: string, rejectUnauthorized: boolean): Promise<void> {
    const oldSocket = activeSocket
    oldSocket.removeAllListeners('data')
    oldSocket.removeAllListeners('timeout')
    oldSocket.removeAllListeners('error')
    oldSocket.removeAllListeners('close')
    buffer = ''
    return new Promise((resolve, reject) => {
      const tlsSock = tls.connect(
        {
          socket: oldSocket,
          servername: host,
          rejectUnauthorized,
        },
        () => {
          attach(tlsSock)
          resolve()
        },
      )
      tlsSock.once('error', (err) => reject(new MailError(`SMTP TLS handshake failed: ${err.message}`)))
    })
  }

  attach(socket)

  return {
    nextReply,
    command,
    replaceWithTls,
    writeRaw: (data: string) => activeSocket.write(data),
    close: () => activeSocket.destroy(),
  }
}

async function sendSmtp(cfg: MailConfig, message: MailMessage): Promise<{ id: string }> {
  const socket = await new Promise<net.Socket | tls.TLSSocket>((resolve, reject) => {
    const onErr = (err: Error) => reject(new MailError(`SMTP connect failed: ${err.message}`))
    if (cfg.smtp.secure) {
      const sock = tls.connect(
        {
          host: cfg.smtp.host,
          port: cfg.smtp.port,
          servername: cfg.smtp.host,
          rejectUnauthorized: cfg.smtp.rejectUnauthorized,
        },
        () => {
          sock.removeListener('error', onErr)
          resolve(sock)
        },
      )
      sock.once('error', onErr)
    } else {
      const sock = net.connect({ host: cfg.smtp.host, port: cfg.smtp.port }, () => {
        sock.removeListener('error', onErr)
        resolve(sock)
      })
      sock.once('error', onErr)
    }
  })

  const smtp = createSmtpSession(socket)
  const messageId = `<${Date.now()}.${randomBytes(8).toString('hex')}@r4manuals.local>`
  try {
    const greeting = await smtp.nextReply()
    if (greeting.code !== 220) throw new MailError(`SMTP greeting failed (${greeting.code})`)
    let ehlo = await smtp.command('EHLO r4manuals.local', [250])

    if (!cfg.smtp.secure && ehlo.lines.some((line) => /\bSTARTTLS\b/i.test(line))) {
      await smtp.command('STARTTLS', [220])
      await smtp.replaceWithTls(cfg.smtp.host, cfg.smtp.rejectUnauthorized)
      ehlo = await smtp.command('EHLO r4manuals.local', [250])
    }

    if (cfg.smtp.user) {
      const authLine = ehlo.lines.find((line) => /\bAUTH\b/i.test(line)) ?? ''
      if (/\bPLAIN\b/i.test(authLine)) {
        const token = Buffer.from(`\0${cfg.smtp.user}\0${cfg.smtp.pass}`, 'utf8').toString('base64')
        await smtp.command(`AUTH PLAIN ${token}`, [235])
      } else {
        await smtp.command('AUTH LOGIN', [334])
        await smtp.command(Buffer.from(cfg.smtp.user, 'utf8').toString('base64'), [334])
        await smtp.command(Buffer.from(cfg.smtp.pass, 'utf8').toString('base64'), [235])
      }
    }

    const fromAddr = envelopeAddress(cfg.from)
    const toAddr = envelopeAddress(message.to)
    await smtp.command(`MAIL FROM:<${fromAddr}>`, [250])
    await smtp.command(`RCPT TO:<${toAddr}>`, [250, 251])
    await smtp.command('DATA', [354])
    smtp.writeRaw(formatMessageData(cfg.from, message, messageId))
    const dataReply = await smtp.nextReply()
    if (dataReply.code !== 250) throw new MailError(`SMTP data rejected (${dataReply.code})`)
    await smtp.command('QUIT', [221, 250]).catch(() => {})
    return { id: messageId }
  } finally {
    smtp.close()
  }
}

async function sendPostmark(cfg: MailConfig, message: MailMessage): Promise<{ id: string }> {
  const res = await fetch('https://api.postmarkapp.com/email', {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'X-Postmark-Server-Token': cfg.postmark.token,
    },
    body: JSON.stringify({
      From: cfg.from,
      To: message.to,
      Subject: message.subject,
      TextBody: message.text,
      MessageStream: cfg.postmark.stream,
    }),
  })
  let data: { MessageID?: string; ErrorCode?: number } = {}
  try {
    data = (await res.json()) as { MessageID?: string; ErrorCode?: number }
  } catch {
    // non-JSON response handled below
  }
  if (res.ok && (data.ErrorCode === 0 || data.ErrorCode === undefined)) {
    return { id: data.MessageID ?? 'postmark' }
  }
  throw new MailError(`Postmark delivery failed (HTTP ${res.status})`)
}

async function sendResend(cfg: MailConfig, message: MailMessage): Promise<{ id: string }> {
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      Authorization: `Bearer ${cfg.resend.apiKey}`,
    },
    body: JSON.stringify({
      from: cfg.from,
      to: [message.to],
      subject: message.subject,
      text: message.text,
    }),
  })
  let data: { id?: string } = {}
  try {
    data = (await res.json()) as { id?: string }
  } catch {
    // non-JSON response handled below
  }
  if (res.ok) {
    return { id: data.id ?? 'resend' }
  }
  throw new MailError(`Resend delivery failed (HTTP ${res.status})`)
}

export async function sendMail(
  message: MailMessage,
  cfg: MailConfig = loadMailConfig(),
): Promise<{ id: string }> {
  if (cfg.provider === 'sink' && cfg.sinkPath) {
    const id = `sink-${Date.now()}-${randomBytes(4).toString('hex')}`
    mkdirSync(path.dirname(cfg.sinkPath), { recursive: true })
    appendFileSync(
      cfg.sinkPath,
      JSON.stringify({ at: new Date().toISOString(), id, from: cfg.from, ...message }) + '\n',
      { mode: 0o600 },
    )
    return { id }
  }
  if (!isMailConfigured(cfg)) {
    throw new MailError('Email delivery is not configured on this server.')
  }
  if (cfg.provider === 'smtp') return sendSmtp(cfg, message)
  if (cfg.provider === 'postmark') return sendPostmark(cfg, message)
  if (cfg.provider === 'resend') return sendResend(cfg, message)
  throw new MailError('Email delivery is not configured on this server.')
}
