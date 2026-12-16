#!/usr/bin/env bash
# Slice 3 acceptance — local Git adapter.
#
# Tag mapping (locked for this script):
#   YAML / display issue ids keep the Slice 2 shape: GOM-R13, GOM-R14, GOM-R13-TR1.
#   Git refs use issued/{abbrev}/{revision} with the fixture revision numbers
#   (not remapped to 1):
#     GOM-R13     → issued/GOM/13
#     GOM-R14     → issued/GOM/14
#     GOM-R13-TR1 → issued/GOM/13-TR/1
#   Git cannot nest issued/GOM/13/TR/1 under issued/GOM/13, so TR tags
#   use the hyphen form from git.yaml. GOM-R14 / GOM-R13-TR1 are never
#   used as git tag names.
#
# Isolation: this script `git init`s a throwaway repo in $TMPDIR and copies
# the fixture into it. That is a private object store — not a worktree of
# fearjet44/revdesk (a worktree would still share issued/ tags and change/
# branches with the application checkout).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
REVDESK=(node --experimental-strip-types "$ROOT/cli/revdesk.ts")
SRC="$ROOT/fixtures/tiny-gom"

pass=0
fail=0

json_get() {
  node -e "
    let s='';
    process.stdin.on('data', d => s += d);
    process.stdin.on('end', () => {
      const j = JSON.parse(s);
      const path = process.argv[1].split('.');
      let v = j;
      for (const k of path) {
        if (v == null) break;
        v = v[k];
      }
      if (v === true || v === false) console.log(v ? 'true' : 'false');
      else if (v == null) console.log('');
      else console.log(v);
    });
  " "$1"
}

expect_exit() {
  local want="$1"
  shift
  set +e
  out="$("${REVDESK[@]}" "$@" 2>&1)"
  code=$?
  set -e
  if [[ "$code" -eq "$want" ]]; then
    pass=$((pass + 1))
    echo "OK  exit $want :: $*"
  else
    fail=$((fail + 1))
    echo "FAIL want exit $want got $code :: $*"
    echo "$out"
  fi
}

expect_ok() {
  set +e
  out="$("${REVDESK[@]}" "$@" 2>&1)"
  code=$?
  set -e
  if [[ "$code" -eq 0 ]]; then
    pass=$((pass + 1))
    echo "OK  :: $*"
  else
    fail=$((fail + 1))
    echo "FAIL exit $code :: $*"
    echo "$out"
  fi
}

contains() {
  local hay="$1" needle="$2" label="$3"
  if [[ "$hay" == *"$needle"* ]]; then
    pass=$((pass + 1))
    echo "OK  contains [$needle] — $label"
  else
    fail=$((fail + 1))
    echo "FAIL missing [$needle] — $label"
    echo "$hay"
  fi
}

file_absent() {
  if [[ ! -e "$1" ]]; then
    pass=$((pass + 1))
    echo "OK  absent $1"
  else
    fail=$((fail + 1))
    echo "FAIL should be absent: $1"
  fi
}

file_present() {
  if [[ -e "$1" ]]; then
    pass=$((pass + 1))
    echo "OK  present $1"
  else
    fail=$((fail + 1))
    echo "FAIL missing: $1"
  fi
}

tag_exists() {
  local repo="$1" tag="$2"
  if git -C "$repo" show-ref --verify --quiet "refs/tags/$tag"; then
    pass=$((pass + 1))
    echo "OK  tag exists $tag"
  else
    fail=$((fail + 1))
    echo "FAIL tag missing $tag"
  fi
}

tag_absent() {
  local repo="$1" tag="$2"
  if git -C "$repo" show-ref --verify --quiet "refs/tags/$tag"; then
    fail=$((fail + 1))
    echo "FAIL tag should not exist: $tag"
  else
    pass=$((pass + 1))
    echo "OK  tag absent $tag"
  fi
}

setup_git_lib() {
  local dest="$1"
  mkdir -p "$dest"
  cp -R "$SRC/." "$dest/"
  git -C "$dest" init -b main >/dev/null
  git -C "$dest" config user.email revdesk@local
  git -C "$dest" config user.name Revdesk
  git -C "$dest" add -A
  git -C "$dest" commit -m "baseline tiny-gom" >/dev/null
  git -C "$dest" tag -a issued/GOM/13 -m "Launch GOM-R13"
}

advance_to_ready() {
  local title="$1"
  expect_ok change start --manual gom --title "$title" --reason-type opspec --ref A099 --kind rev --section gom.ident
  NEW="$("${REVDESK[@]}" change list --json | node -e "let s='';process.stdin.on('data',d=>s+=d);process.stdin.on('end',()=>{const a=JSON.parse(s);console.log(a.find(c=>c.status==='draft').id)})")"
  expect_ok change submit "$NEW"
  expect_ok change approve "$NEW" --role chief-pilot
  expect_ok instrument attach "$NEW" --file "$LETTERS/poi-acceptance.txt" --type acceptance-letter --authority poi --dated 2026-09-12
}

WORK="$(mktemp -d "${TMPDIR:-/tmp}/revdesk-slice3.XXXXXX")"
WORK7=""
WORK8=""
WORK9=""
WORK10=""
trap 'rm -rf "$WORK" "$WORK7" "$WORK8" "$WORK9" "$WORK10"' EXIT
setup_git_lib "$WORK"
export REVDESK_DATA="$WORK"
LETTERS="$WORK/letters"

echo "WORK=$WORK"

echo "=== 1 git status + baseline tag issued/GOM/13 ==="
expect_ok git status
gst="$("${REVDESK[@]}" git status --json)"
contains "$gst" '"enabled": true' "git status enabled"
rootj="$(printf '%s' "$gst" | json_get root)"
if [[ -n "$rootj" && -d "$rootj" ]]; then
  pass=$((pass + 1))
  echo "OK  git status root $rootj"
else
  fail=$((fail + 1))
  echo "FAIL git status root=$rootj"
  echo "$gst"
fi
tag_exists "$WORK" "issued/GOM/13"
expect_exit 2 git tag
expect_exit 2 git push

echo "=== 2 issue with no instrument → exit 2, no new tag ==="
before_tags="$(git -C "$WORK" tag | grep '^issued/' | sort | tr '\n' ' ')"
set +e
out="$("${REVDESK[@]}" issue CHG-014 --effective 2026-09-15 2>&1)"
code=$?
set -e
if [[ "$code" -eq 2 ]] && [[ "$out" == *"instrument"* || "$out" == *"tr issue"* ]]; then
  pass=$((pass + 1))
  echo "OK  issue blocked without instrument"
else
  fail=$((fail + 1))
  echo "FAIL step 2 code=$code"
  echo "$out"
fi
after_tags="$(git -C "$WORK" tag | grep '^issued/' | sort | tr '\n' ' ')"
if [[ "$before_tags" == "$after_tags" ]]; then
  pass=$((pass + 1))
  echo "OK  no new issued/ tag"
else
  fail=$((fail + 1))
  echo "FAIL tags changed: [$before_tags] → [$after_tags]"
fi
tag_absent "$WORK" "issued/GOM/14"
tag_absent "$WORK" "GOM-R14"

echo "=== 3 tr issue with CP letter → yaml + tag; withdraw dies ==="
expect_ok tr issue CHG-014 --parent GOM-R13 --authority chief-pilot --file "$LETTERS/cp-tr-letter.txt" --expires 2026-12-15
file_present "$WORK/control/trs/GOM-R13-TR1.yaml"
tag_exists "$WORK" "issued/GOM/13-TR/1"
tag_absent "$WORK" "GOM-R13-TR1"
trjson="$("${REVDESK[@]}" tr show GOM-R13-TR1 --json)"
contains "$trjson" '"git_tag": "issued/GOM/13-TR/1"' "TR git_tag"
tr_sha="$(printf '%s' "$trjson" | json_get source_commit)"
tag_sha="$(git -C "$WORK" rev-parse "issued/GOM/13-TR/1^{commit}")"
if [[ -n "$tr_sha" && "$tr_sha" == "$tag_sha" ]]; then
  pass=$((pass + 1))
  echo "OK  TR source_commit matches tag"
else
  fail=$((fail + 1))
  echo "FAIL TR source_commit=$tr_sha tag=$tag_sha"
fi
expect_exit 2 change withdraw CHG-014 --why "should die"

echo "=== 4 full issue with POI letter → issued/GOM/14 annotated ==="
advance_to_ready "Incorporate and advance"
expect_ok issue "$NEW" --effective 2026-09-15
file_present "$WORK/control/issues/GOM-R14.yaml"
tag_exists "$WORK" "issued/GOM/14"
tag_absent "$WORK" "GOM-R14"
objtype="$(git -C "$WORK" cat-file -t issued/GOM/14)"
if [[ "$objtype" == "tag" ]]; then
  pass=$((pass + 1))
  echo "OK  issued/GOM/14 is annotated"
else
  fail=$((fail + 1))
  echo "FAIL issued/GOM/14 type=$objtype want tag"
fi
ijson="$("${REVDESK[@]}" issue show GOM-R14 --json)"
contains "$ijson" '"git_tag": "issued/GOM/14"' "issue git_tag"
iss_sha="$(printf '%s' "$ijson" | json_get source_commit)"
iss_skip="$(printf '%s' "$ijson" | json_get git_skipped)"
tag14="$(git -C "$WORK" rev-parse "issued/GOM/14^{commit}")"
if [[ -n "$iss_sha" && "$iss_sha" == "$tag14" ]]; then
  pass=$((pass + 1))
  echo "OK  R14 source_commit matches tag"
else
  fail=$((fail + 1))
  echo "FAIL R14 source_commit=$iss_sha tag=$tag14"
fi
if [[ "$iss_skip" == "false" ]]; then
  pass=$((pass + 1))
  echo "OK  git_skipped false"
else
  fail=$((fail + 1))
  echo "FAIL git_skipped=$iss_skip"
fi
ljson="$("${REVDESK[@]}" launched gom --json)"
contains "$ljson" '"tag": "issued/GOM/14"' "launched tag"
tok="$(printf '%s' "$ljson" | json_get tag_ok)"
if [[ "$tok" == "true" ]]; then
  pass=$((pass + 1))
  echo "OK  tag_ok true"
else
  fail=$((fail + 1))
  echo "FAIL tag_ok=$tok"
  echo "$ljson"
fi

echo "=== 5 second tag of the same name → exit 2, first SHA unchanged ==="
advance_to_ready "Would be R15"
SHA15_BEFORE="$(git -C "$WORK" rev-parse HEAD)"
git -C "$WORK" tag -a issued/GOM/15 -m "preexisting"
SHA15="$(git -C "$WORK" rev-parse issued/GOM/15)"
SHA14_BEFORE="$(git -C "$WORK" rev-parse issued/GOM/14)"
expect_exit 2 issue "$NEW" --effective 2026-10-01
file_absent "$WORK/control/issues/GOM-R15.yaml"
SHA15_AFTER="$(git -C "$WORK" rev-parse issued/GOM/15)"
SHA14_AFTER="$(git -C "$WORK" rev-parse issued/GOM/14)"
if [[ "$SHA15" == "$SHA15_AFTER" ]]; then
  pass=$((pass + 1))
  echo "OK  issued/GOM/15 SHA unchanged"
else
  fail=$((fail + 1))
  echo "FAIL issued/GOM/15 moved $SHA15 → $SHA15_AFTER"
fi
if [[ "$SHA14_BEFORE" == "$SHA14_AFTER" ]]; then
  pass=$((pass + 1))
  echo "OK  issued/GOM/14 SHA unchanged"
else
  fail=$((fail + 1))
  echo "FAIL issued/GOM/14 moved"
fi
# unused but documents that the pre-tag was not HEAD-rewritten by -f
if [[ -n "$SHA15_BEFORE" ]]; then
  true
fi

echo "=== 6 git tag -f then launched --json → tag_ok false ==="
OTHER="$(git -C "$WORK" rev-parse "issued/GOM/13^{commit}")"
git -C "$WORK" tag -f issued/GOM/14 "$OTHER"
tok2="$("${REVDESK[@]}" launched gom --json | json_get tag_ok)"
if [[ "$tok2" == "false" ]]; then
  pass=$((pass + 1))
  echo "OK  tag_ok false after force-move"
else
  fail=$((fail + 1))
  echo "FAIL tag_ok=$tok2 after git tag -f"
fi

echo "=== 7 enabled: false → YAML launch, no tags, git_skipped ==="
WORK7="$(mktemp -d "${TMPDIR:-/tmp}/revdesk-slice3-off.XXXXXX")"
setup_git_lib "$WORK7"
cat > "$WORK7/.revdesk/git.yaml" <<'YAML'
enabled: false

change_branch: "change/{change_id}"
full_tag: "issued/{abbrev}/{revision}"
tr_tag: "issued/{abbrev}/{parent_revision}-TR/{seq}"
annotated: true
update_ref_on_full_issue: ""
push_on_launch: false
author_name: "Revdesk"
author_email: "revdesk@local"
issue_id: "{abbrev}-{revision}"
YAML
export REVDESK_DATA="$WORK7"
LETTERS="$WORK7/letters"
expect_ok instrument attach CHG-014 --file "$LETTERS/poi-acceptance.txt" --type acceptance-letter --authority poi --dated 2026-09-12
expect_ok issue CHG-014 --effective 2026-09-15
file_present "$WORK7/control/issues/GOM-R14.yaml"
tag_absent "$WORK7" "issued/GOM/14"
tag_exists "$WORK7" "issued/GOM/13"
skip7="$("${REVDESK[@]}" issue show GOM-R14 --json | json_get git_skipped)"
sc7="$("${REVDESK[@]}" issue show GOM-R14 --json | json_get source_commit)"
if [[ "$skip7" == "true" ]]; then
  pass=$((pass + 1))
  echo "OK  git_skipped true when disabled"
else
  fail=$((fail + 1))
  echo "FAIL git_skipped=$skip7"
fi
if [[ -z "$sc7" ]]; then
  pass=$((pass + 1))
  echo "OK  source_commit null when disabled"
else
  fail=$((fail + 1))
  echo "FAIL source_commit=$sc7 want empty"
fi

echo "=== 8 dirty scratch.tmp at repo root → launch exit 2 ==="
WORK8="$(mktemp -d "${TMPDIR:-/tmp}/revdesk-slice3-dirty.XXXXXX")"
setup_git_lib "$WORK8"
export REVDESK_DATA="$WORK8"
LETTERS="$WORK8/letters"
expect_ok instrument attach CHG-014 --file "$LETTERS/poi-acceptance.txt" --type acceptance-letter --authority poi --dated 2026-09-12
echo "scratch" > "$WORK8/scratch.tmp"
set +e
out="$("${REVDESK[@]}" issue CHG-014 --effective 2026-09-15 2>&1)"
code=$?
set -e
if [[ "$code" -eq 2 ]] && [[ "$out" == *"scratch.tmp"* ]]; then
  pass=$((pass + 1))
  echo "OK  dirty scratch.tmp blocked"
else
  fail=$((fail + 1))
  echo "FAIL step 8 code=$code"
  echo "$out"
fi
file_absent "$WORK8/control/issues/GOM-R14.yaml"
tag_absent "$WORK8" "issued/GOM/14"

echo "=== 9 third-party .eml attach, issue succeeds, tag exists ==="
WORK9="$(mktemp -d "${TMPDIR:-/tmp}/revdesk-slice3-eml.XXXXXX")"
setup_git_lib "$WORK9"
export REVDESK_DATA="$WORK9"
EML_TMP="$(mktemp "${TMPDIR:-/tmp}/revdesk-vendor.XXXXXX")"
EML="$EML_TMP.eml"
mv "$EML_TMP" "$EML"
cat > "$EML" <<'EML'
From: vendor@example.com
To: chiefpilot@operator.example
Subject: Third-party manual revision
Date: 2 Sep 2026

Please place revision 14 of this third-party manual in crew libraries.
EML
expect_ok instrument attach CHG-014 --file "$EML" --type third-party-letter --authority third-party --dated 2026-09-02
expect_ok issue CHG-014 --effective 2026-09-02
file_present "$WORK9/control/issues/GOM-R14.yaml"
tag_exists "$WORK9" "issued/GOM/14"
tag_absent "$WORK9" "GOM-R14"
eml_type="$(git -C "$WORK9" cat-file -t issued/GOM/14 2>/dev/null || true)"
if [[ "$eml_type" == "tag" ]]; then
  pass=$((pass + 1))
  echo "OK  third-party launch tag annotated"
else
  fail=$((fail + 1))
  echo "FAIL third-party tag type=$eml_type"
fi
rm -f "$EML"

echo "=== 10 private origin sync & push_on_launch (T4.1 / #39) ==="
# Solo / no-origin sync skips cleanly (exit 0, skipped: true).
export REVDESK_DATA="$WORK9"
solo_sync="$("${REVDESK[@]}" sync --json)"
contains "$solo_sync" '"skipped": true' "solo sync skips cleanly"

WORK10="$(mktemp -d "${TMPDIR:-/tmp}/revdesk-slice3-origin.XXXXXX")"
BARE="$WORK10/origin.git"
SEED="$WORK10/seed"
DESK_A="$WORK10/desk-a"
DESK_B="$WORK10/desk-b"
DESK_C="$WORK10/desk-c"
git init --bare -b main "$BARE" >/dev/null
setup_git_lib "$SEED"
sed 's/push_on_launch: false/push_on_launch: true/' "$SEED/.revdesk/git.yaml" > "$SEED/.revdesk/git.yaml.tmp"
mv "$SEED/.revdesk/git.yaml.tmp" "$SEED/.revdesk/git.yaml"
git -C "$SEED" add .revdesk/git.yaml
git -C "$SEED" commit -m "enable push_on_launch" >/dev/null
git -C "$SEED" remote add origin "$BARE"
git -C "$SEED" push origin main refs/tags/issued/GOM/13 >/dev/null 2>&1
git clone "$BARE" "$DESK_A" >/dev/null 2>&1
git clone "$BARE" "$DESK_B" >/dev/null 2>&1

# 10a. No instrument → exit 2, no tag locally or on origin.
export REVDESK_DATA="$DESK_A"
LETTERS="$DESK_A/letters"
expect_exit 2 issue CHG-014 --effective 2026-09-15
tag_absent "$DESK_A" "issued/GOM/14"
tag_absent "$BARE" "issued/GOM/14"

# 10b. Full issue with push_on_launch: true → pushes HEAD (with source_commit) + annotated issued/GOM/14 to origin.
expect_ok instrument attach CHG-014 --file "$LETTERS/poi-acceptance.txt" --type acceptance-letter --authority poi --dated 2026-09-12
expect_ok issue CHG-014 --effective 2026-09-15
tag_exists "$BARE" "issued/GOM/14"
bare_type="$(git -C "$BARE" cat-file -t issued/GOM/14 2>/dev/null || true)"
if [[ "$bare_type" == "tag" ]]; then
  pass=$((pass + 1))
  echo "OK  origin issued/GOM/14 is annotated"
else
  fail=$((fail + 1))
  echo "FAIL origin issued/GOM/14 type=$bare_type want tag"
fi
bare_r14_yaml="$(git -C "$BARE" show main:control/issues/GOM-R14.yaml 2>/dev/null || true)"
r14_sha="$(git -C "$BARE" rev-parse "issued/GOM/14^{commit}")"
contains "$bare_r14_yaml" "source_commit: $r14_sha" "origin main carries GOM-R14 source_commit"

# 10c. Desk B syncs → pulls commits + issued/GOM/14, launched shows tag_ok: true.
export REVDESK_DATA="$DESK_B"
sync_b="$("${REVDESK[@]}" sync --json)"
contains "$sync_b" '"ok": true' "desk B sync ok"
contains "$sync_b" '"issued/GOM/14"' "desk B fetched issued/GOM/14"
lb_json="$("${REVDESK[@]}" launched gom --json)"
contains "$lb_json" '"full": "GOM-R14"' "desk B sees GOM-R14"
contains "$lb_json" '"tag_ok": true' "desk B tag_ok true"

# 10d. TR issue on Desk A with push_on_launch: true → pushes HEAD + issued/GOM/14-TR/1, Desk B syncs it.
export REVDESK_DATA="$DESK_A"
expect_ok change start --manual gom --title "Origin TR" --reason-type opspec --ref A099 --kind tr --section gom.ident
TR_CHG="$("${REVDESK[@]}" change list --json | node -e "let s='';process.stdin.on('data',d=>s+=d);process.stdin.on('end',()=>{const a=JSON.parse(s);console.log(a.find(c=>c.status==='draft').id)})")"
expect_ok change submit "$TR_CHG"
expect_ok change approve "$TR_CHG" --role chief-pilot
expect_ok tr issue "$TR_CHG" --parent GOM-R14 --authority chief-pilot --file "$LETTERS/cp-tr-letter.txt" --expires 2026-12-15
tag_exists "$BARE" "issued/GOM/14-TR/1"
bare_tr_yaml="$(git -C "$BARE" show main:control/trs/GOM-R14-TR1.yaml 2>/dev/null || true)"
tr14_sha="$(git -C "$BARE" rev-parse "issued/GOM/14-TR/1^{commit}")"
contains "$bare_tr_yaml" "source_commit: $tr14_sha" "origin main carries GOM-R14-TR1 source_commit"
export REVDESK_DATA="$DESK_B"
sync_b2="$("${REVDESK[@]}" sync --json)"
contains "$sync_b2" '"issued/GOM/14-TR/1"' "desk B fetched issued/GOM/14-TR/1"
file_present "$DESK_B/control/trs/GOM-R14-TR1.yaml"

# 10e. Offline launch (push_on_launch: false) then revdesk sync pushes HEAD + issued/GOM/15.
export REVDESK_DATA="$DESK_A"
sed 's/push_on_launch: true/push_on_launch: false/' "$DESK_A/.revdesk/git.yaml" > "$DESK_A/.revdesk/git.yaml.tmp"
mv "$DESK_A/.revdesk/git.yaml.tmp" "$DESK_A/.revdesk/git.yaml"
advance_to_ready "Offline then sync R15"
expect_ok issue "$NEW" --effective 2026-10-01
tag_exists "$DESK_A" "issued/GOM/15"
tag_absent "$BARE" "issued/GOM/15"
sync_a="$("${REVDESK[@]}" sync --json)"
contains "$sync_a" '"ok": true' "desk A sync ok after offline launch"
contains "$sync_a" '"issued/GOM/15"' "desk A pushed issued/GOM/15"
tag_exists "$BARE" "issued/GOM/15"

# 10f. Remote tag collision preflight (push_on_launch: true) refuses before writing YAML or local tag.
sed 's/push_on_launch: false/push_on_launch: true/' "$DESK_A/.revdesk/git.yaml" > "$DESK_A/.revdesk/git.yaml.tmp"
mv "$DESK_A/.revdesk/git.yaml.tmp" "$DESK_A/.revdesk/git.yaml"
git -C "$DESK_A" add .revdesk/git.yaml
git -C "$DESK_A" commit -m "re-enable push_on_launch" >/dev/null
expect_ok sync
BARE_HEAD="$(git -C "$BARE" rev-parse main)"
git -C "$BARE" tag -a issued/GOM/16 -m "preexisting on origin" "$BARE_HEAD"
BARE_16_BEFORE="$(git -C "$BARE" rev-parse issued/GOM/16)"
advance_to_ready "Blocked by remote tag R16"
expect_exit 2 issue "$NEW" --effective 2026-11-01
file_absent "$DESK_A/control/issues/GOM-R16.yaml"
tag_absent "$DESK_A" "issued/GOM/16"
BARE_16_AFTER="$(git -C "$BARE" rev-parse issued/GOM/16)"
if [[ "$BARE_16_BEFORE" == "$BARE_16_AFTER" ]]; then
  pass=$((pass + 1))
  echo "OK  origin issued/GOM/16 unchanged"
else
  fail=$((fail + 1))
  echo "FAIL origin issued/GOM/16 moved"
fi

# 10g. Externally moved tag on origin: sync reports mismatch (exit 2) without moving either tag; fresh clone sees tag_ok: false.
LOCAL_15_BEFORE="$(git -C "$DESK_A" rev-parse "issued/GOM/15^{commit}")"
OLDER_SHA="$(git -C "$BARE" rev-parse "issued/GOM/13^{commit}")"
git -C "$BARE" tag -f issued/GOM/15 "$OLDER_SHA" >/dev/null
expect_exit 2 sync --json
contains "$out" '"ok": false' "sync reports mismatch ok=false"
contains "$out" '"tag": "issued/GOM/15"' "sync names mismatched tag"
LOCAL_15_AFTER="$(git -C "$DESK_A" rev-parse "issued/GOM/15^{commit}")"
BARE_15_AFTER="$(git -C "$BARE" rev-parse "issued/GOM/15^{commit}")"
if [[ "$LOCAL_15_BEFORE" == "$LOCAL_15_AFTER" && "$BARE_15_AFTER" == "$OLDER_SHA" ]]; then
  pass=$((pass + 1))
  echo "OK  neither local nor origin issued/GOM/15 was overwritten by sync"
else
  fail=$((fail + 1))
  echo "FAIL issued/GOM/15 modified during sync"
fi
git clone "$BARE" "$DESK_C" >/dev/null 2>&1
export REVDESK_DATA="$DESK_C"
lc_tok="$("${REVDESK[@]}" launched gom --json | json_get tag_ok)"
if [[ "$lc_tok" == "false" ]]; then
  pass=$((pass + 1))
  echo "OK  fresh clone detects tag_ok false after external origin move"
else
  fail=$((fail + 1))
  echo "FAIL fresh clone tag_ok=$lc_tok want false"
fi

echo ""
echo "PASS=$pass FAIL=$fail"
if [[ "$fail" -gt 0 ]]; then
  exit 1
fi
echo "Slice 3 acceptance passed."
