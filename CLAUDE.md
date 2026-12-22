# Strip `[External]` tags from Thunderbird subject lines

## What this is

A FiltaQuilla "JavaScript Action" filter script that removes `[External]` /
`[EXT]` / `[Extern]` tags from incoming mail subjects in Thunderbird, and
collapses the repeated `Re:` / `Fwd:` prefixes that accumulate when a thread
passes between institutions that each add their own tag.

Context: nearly all of this user's mail is external (university research, highly
collaborative), so the tag carries no signal and only trains them to ignore that
part of the subject line.

## Files

- `README.md` — the user-facing setup and troubleshooting guide. This is what
  colleagues are handed, so it has to stay in step with the script.
- `tidy-subject.js` — the script. Lives on disk; loaded by the filter. This is
  the only copy; the earlier `tidy-inbound-subject.js` and
  `tidy-inbound-subject-debug.js` generations were removed, the latter because
  it predated the `mime2DecodedSubject` fix and so reproduced invariant 1's bug
  while looking like the better-instrumented copy.
- `filter-action.js` — the one line pasted into the FiltaQuilla action.
- `test.js` — node harness. Run `node test.js` after any change.
- `procmail/` — an independent server-side variant: a Perl filter that rewrites
  the real `Subject:` header at delivery. An alternative to the Thunderbird
  setup rather than a companion to it, and unusable where O365 delivers the
  mailbox directly. See `procmail/PROCMAIL.md`.

## How it is wired up

FiltaQuilla filter action (one line, loads the real script from disk):

```js
Services.scriptloader.loadSubScriptWithOptions('file:///home/you/bin/tidy-subject.js', {target: this, allowUnsafeURL: true});
```

`allowUnsafeURL` is required: without it, Thunderbird 153 and later reject
`file:` URLs with `Trying to load untrusted URI`. (A comment in FiltaQuilla's
source says 155, but 153 enforces it too.) Thunderbird 140 ignores the option,
so the one line serves both. Do not simplify it to `loadSubScript(url, this)`.

Filter config in `msgFilterRules.dat`: `enabled="yes"`, `type="17"`
(= InboxRule 0x01 + Manual 0x10, i.e. on new mail before junk classification,
and on manual runs), `action="Custom"`,
`customId="filtaquilla@mesquilla.com#javascriptAction"`, `condition="ALL"`.

Requires `extensions.filtaquilla.javascriptAction.enabled` = true. This is read
**once at add-on init** and cached, so toggling it requires a Thunderbird
restart. (`JavascriptEnabled` and `javascriptActionBody.enabled` are different
features and irrelevant here — the first gates a custom *search term*, the
second a different action.)

## Design: non-destructive by choice

The script writes `hdr.subject`, which updates only Thunderbird's folder index
(`.msf`). **The message source on the IMAP server is never touched.**
Consequences:

- No IMAP re-upload. `Message-ID` / `References` / `In-Reply-To` are untouched,
  so threading cannot break. This was the deciding factor over a rewrite-based
  approach.
- Reply/forward inherits the tidied subject, so outbound mail stops propagating
  the tag pile-up. (Verified.) This is why the separate TidySubject add-on is
  not needed.
- Phone and webmail still show the original tagged subjects.
- `Repair Folder` rebuilds the index and reverts subjects. Harmless; re-run.
- Forward-only by design. Archives (~30k messages, 10+ years) are deliberately
  left alone: the archive tags are inert, and a bug in a batch rewrite would
  multiply across irreplaceable mail.

## Invariants — do not break these

1. **Read `mime2DecodedSubject`, write `subject`.** `nsIMsgDBHdr.subject`
   returns the RAW header, still RFC 2047 encoded whenever the subject contains
   any non-ASCII character. Reading it silently skipped every message with a
   curly apostrophe, accented name or dash — this was the longest-running bug in
   this project and it is invisible without a test that distinguishes the two.
   FiltaQuilla's own code reads `mime2DecodedSubject` everywhere for the same
   reason; its `_mimeAppend` writes plain decoded text back, so that is the
   established pattern.

2. **Match only bracketed, known tag strings.** Never a generic `\[.*?\]` —
   that eats `[JIRA-1234]`, mailing-list tags, and so on. Never bare-word
   matching either; `EXT` unbracketed matches inside "next", "context".

3. **Require a colon after a prefix alias.** This is what stops `Reference:` and
   `Report:` being mistaken for `Re:`.

4. **Never produce an empty subject.** A subject that is nothing but a tag is
   left alone.

5. **Gate the write on an actual change.** This gives idempotency and avoids
   pointless work on ~95% of mail.

## Why the script contains no regexes and no backslashes

Historical, and now partly moot. When the script was stored inline in the filter
action, Thunderbird's `msgFilterRules.dat` round trip mangled it — newlines
become U+2028 (FiltaQuilla repairs this explicitly at `saferEval`), and double
quotes are backslash-escaped. Two separate `SyntaxError`s resulted. Rewriting
without regexes or backslashes removed that class of failure.

Loading from disk now avoids the storage path entirely, so regexes would be safe
again. Leaving the code as plain string scanning anyway: it is readable, it is
tested, and it cannot regress this way.

## Covering server-side-filed folders

Established while working this out; recorded so it is not re-derived. The
user-facing version is the README's *Covering folders other than the Inbox*.

- The gate is `mFlags & nsMsgFolderFlags::Inbox || m_applyIncomingFilters` in
  `nsImapMailFolder::UpdateFolderWithListener()`. The value comes from
  `GetInheritedStringProperty("applyIncomingFilters", ...)` compared with
  `EqualsLiteral("true")` — hence a **String** pref containing `true`. A Boolean
  reads back empty and fails silently.
- Because it is an *inherited* property, `mail.server.serverN.*` and
  `mail.server.default.*` both work. Per-account is preferable; the switch is
  account-wide and makes every filter in that account run on every folder, which
  is only safe here because this profile has exactly one filter.
- The run is `nsMsgFilterType::InboxRule`, which `type="17"` already carries, so
  the filter definition needs no change.
- **"Periodically" is a dead end.** The periodic runner only targets the Inbox
  (bug 1602704, still open). The earlier note here was wrong twice: 0x80 is
  `Archive`, `Periodic` is 0x100, and neither would have helped.
- `check_all_folders_for_new` is needed too, or the folders are never polled and
  nothing arrives to filter. It rides the biff timer, not IDLE, so it does not
  change the user's check interval. It skips Trash, and before Thunderbird 145
  it also skips Junk (bug 1986092, not backported to 140).
- The hook fires as headers are **downloaded**, so clicking into a folder of
  already-known messages does nothing. Testing needs a genuine arrival.
- Reading the filter log with more than one account is a trap: each account has
  its own list, and a `Running 0 filters from ListN` line is likely a different
  account's empty list rather than this filter failing.
- `MOZ_LOG_FILE` has `.moz_log` appended by Gecko.

This works on both Thunderbird 140 and 153, including with server-side Outlook
rules that file mail into many non-Inbox folders.

## Gotchas

- The script loader **caches by URL**. After editing the file, restart
  Thunderbird or add `ignoreCache: true` to the `loadSubScriptWithOptions`
  options, keeping `allowUnsafeURL: true`.
- **`filterlog.html` cannot show a script failure.** Thunderbird logs `Applied
  filter` even when the script never loads, because FiltaQuilla's `saferEval`
  catches the exception and only reports it to the Error Console. Trust the
  `INVOKED` line instead.
- On Thunderbird 153, the Message Filters window can stay stuck in its "running"
  state after a completed Run Now, because the `stop-meteors` message it waits
  for never arrives (cause unknown). **Stop** closes it, and the results stand.
- The script logs `tidy-subject: INVOKED on <folder>, N header(s)` on every run
  regardless of `DEBUG`. Absence of the line means the action never ran; the
  count separates "not invoked" from "invoked, given nothing"; the folder name
  says which folders the run reached. `fq_folderName` tries `localizedName`,
  `prettyName` and `name` in turn because nsIMsgFolder has moved the display
  name between versions, and deliberately avoids the folder URI, which carries
  username and host.
  Everything else is DEBUG-gated, including the readback that checks the write
  actually stuck.
- Messages filed into other folders by **server-side rules** never reach the
  Inbox, so the Inbox-only filter run never sees them. Addressed by the two
  preferences above; without those they stay tagged until a manual run.

## Open items

- Tag list needs extending as new institutional variants appear
  (`EXTERNAL_TAGS` at the top of the script).
- Colleagues are using this too. Anyone who took the pre-`mime2DecodedSubject`
  version has a copy that silently skips non-ASCII subjects. Anyone whose
  filter line is a plain `loadSubScript` call has to change it by hand for
  Thunderbird 153 and later.
- FiltaQuilla is built on Experiment APIs and is version-coupled to Thunderbird
  (currently v6.3, min TB 140). A TB update can disable it outright.
