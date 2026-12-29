# Job Scout in Telegram

Use a private chat. The owner must grant access to new members. Type /menu to reopen the main screen or /cancel to leave a prompt. Dialog buttons expire after 30 minutes or when you replace the active dialog.

## Find a job

1. Open /start and choose **Set up my search**. Select a profession or **Other**.
2. Keep the suggested keywords or send your own comma-separated list. One matching term is enough. Preferred skills affect ranking. You can skip them.
3. Pick regions and work setups. Check **Preview jobs** before saving. Changing selections does not consume your catalog quota. Each requested preview counts as one catalog request.
4. Review the search and send a different name if needed. A search without a profession or keywords requires explicit confirmation. Disable the starter QA search if you no longer want it.
5. Use **Searches** to edit filters. A duplicate starts disabled. Saving a regional selection replaces custom locations. Salary settings accept a currency, period and tax basis. Use **Other or advanced** for other currencies and month-to-year comparisons.

**Find jobs** shows active matches. **New jobs** lists matches whose cards you have not opened. Opening a card records your latest view for that job. /day and /week use the date the catalog first discovered the job. **Missing details** lists jobs that would otherwise match but lack required details such as work setup or region.

Each result opens a card with a link, details, and actions. **Next job** and **Previous job** move within a page. **Back to results** restores the ordered result snapshot and the current page. Refresh results or reopen /new to remove jobs opened in this session. **Exclude company** hides jobs by normalized company name from your searches and future alerts. Restore up to 100 excluded names individually in /companies. Existing saves and applications remain accessible.

## Notifications

Open /notifications to choose instant delivery or a daily digest. The first activation can queue up to ten existing matches. Keywords may be sent to employers’ sites for matching. A frequency change preserves a pause. Use **Resume** or /resume to start delivery again.

Set **Time zone**, **Quiet hours**, **Digest time** and the weekday option in the same panel. Custom values are available with /timezone Europe/Sofia, /quiet 22:00-08:00 and /schedule digest 09:30. Times are local to the configured zone. Delivery can start later if quiet hours overlap the digest time.

## Track applications

**Mark applied** records your action. It never submits a résumé. Open **Applications** or /track to filter by stage, change status, review history, add a note or contact and set a follow-up reminder. /applied still opens the simple list.

Notes and contacts are stored in the bot’s SQLite database and may appear in Telegram history and backups. Anyone with database access can read them. Avoid sensitive information. Reply with a single dash to clear a field. Undoing the application mark removes the job from the tracker and cancels its reminder. Marking it again makes its existing notes and status history accessible again.

Reminders require notifications to be enabled and respect pauses, quiet hours and weekdays. Archiving or rejecting an application cancels its pending reminder. If delivery cannot be confirmed, check the tracker before scheduling another reminder. The bot does not retry an uncertain send automatically.

## Personal stats

**My week** or /weekly covers the last seven days. It counts distinct job views, current marks made during the period and jobs moved to interview. Delivery statistics count jobs queued in that period and confirmed as sent. Your top search is based on those deliveries for searches that still exist.

After you hide three jobs for **Different role** with a common supported title term, the report may suggest excluding that term. Choose a search to apply the exclusion, ignore it, or stop suggestions for that term. No search changes automatically.

The owner can open **Manage bot** to manage sources, review performance and see the member list. Personal activity reports are separate from the owner’s system-wide /metrics.


## 3.0.21 · search-quality

Unknown requirements now go to Missing details by default. Override with /set 1 missing salary allow (fields salary, level, mode, location, region, mobility, remote and policies review, reject, allow, default). New jobs keeps opened cards in the current browsing session until Refresh results or /new. Applied jobs leave New jobs.


## 3.0.22 · job-freshness

Cards show the last sighting. After 7 days the listing is unverified, after 30 possibly expired. Age alone never closes it. Check availability requests an allowed public page under the existing robots and host policies. A reachable page does not guarantee hiring is open.


## 3.0.23 · professional-profile

Use /career for profile fields and examples. Separate skills, required, avoid, mode, contract, regions, languages and level with commas. Use years for experience per technology. The profile belongs to your account and is separate from the owner's /profile AI text. Avoid sensitive information.


## 3.0.24 · match-score

Use /rank score 40 75 to sort by fit, require 40% in results and 75% for notifications. /rank skills 0 0 restores defaults. Required and avoid terms in /career always filter matches. Only configured criteria contribute. Missing evidence earns zero points. Data percentage shows the share of weighted criteria with evidence. Scores are keyword heuristics, not hiring probabilities.


## 3.0.25 · search-intelligence

Run /diagnose 1 for independent counts of additional matches without each constraint. /set 1 synonyms on expands selected English terms locally. Add full-text groups using /set 1 rules Java | Python & SQL & !Lead (one alternative per group, all groups required, ! excludes). Clear with /set 1 rules -. Site queries still use original keywords.


## 3.0.26 · daily-experience

Create folders with /folder create NAME. Use Folders on a card to toggle membership, Compare to select up to three jobs and Later for reminders. Removing from a folder keeps the saved mark. Save, hide or mark applied and move to the next card in one tap. /rank also supports published, company and salary (grouped by currency, period and tax basis, without conversion). Daily digests include role details and current application counts.


## 3.0.27 · company-tracking

Follow company creates a regular exact-company search in your catalog. Adjust or remove it via Searches. /follow on enables change alerts for saved jobs, /follow off disables them. Matching publication links share a card. Similar jobs shows separate same-company title matches for manual comparison.


## 3.0.28 · application-crm

Applications now include screening, technical and final interviews, assignments and outcomes. Start over requires confirmation and clears previous application details. Schedule interview now opens a picker. The explicit UTC offset command remains available. One upcoming meeting per application. /calendar export downloads ICS. Reminders are scheduled 24 hours and one hour before the meeting when still in the future. /calendar auto on sets follow-ups seven days after marking applied and three days after entering an interview stage. Notification settings apply.


## 3.0.29 · career-analytics

/stats 7, 30, 90 or 365 compares two rolling periods. Counts include repeat actions, even when undone. Responses are inferred from recorded stage changes, not email. Only events from this release onwards are logged. /stats 30 csv and /stats 30 json export personal activity to your Telegram chat, without notes and contacts.


## 3.0.30 · ai-assistant

Analyze fit and Prepare interview use skill evidence and excerpts for members. The owner can enable local Ollama with /ai on. Generated answers use the existing AI quota, cache and timeouts. Review any AI output against the job description.


## 3.0.31 · resume-tools

/cv lists commands. Upload only with caption /cv import NAME, or paste /cv add NAME TEXT. Limit five versions, 2 MB, ten PDF pages, 6000 characters per version. No OCR. /cv skills NAME confirms detected terms. CV tools compares versions, prepares a text draft or a cover letter. Owner AI uses local Ollama when enabled. No application is submitted. /cv delete NAME confirm removes the stored version, not backups or Telegram history.


## 3.0.32 · localization

Use /language en, /language ru or /language bg. Menus, guided setup, primary controls, help and common messages follow the account language. Some advanced prompts, diagnostic details, errors and generated text remain in English. Commands and field names stay the same across languages.


## 3.0.33 · listing-accuracy

Set /career country BG to enforce a country of residence for remote roles. Offices and eligible countries are shown separately. Pay ranges retain both limits. Closed listings no longer prompt a new application.


## 3.0.34 · localized-formats

The same pay formatter is used in search, comparison, cards and alerts. Amounts use your interface language and retain the original currency, pay period and tax basis.


## 3.0.35 · compact-card

The primary card starts with the title. Details provides the complete stored description in pages. More opens secondary actions, CV tools, reminders, company controls and undo.


## 3.0.36 · navigation

Browse controls update the same Telegram message. A rejected edit falls back to a newly bound message. Alerts and reply prompts stay separate. Comparison, folders and reminders keep the current page.


## 3.0.37 · result-views

Lists now use numbered buttons, a count and a stable snapshot of ordered IDs. Open one job, browse one by one, or choose Quick review to mark and advance with Undo. Refresh results rebuilds the list.


## 3.0.38 · dashboard

The dashboard shows your queue, active applications, saved count and upcoming interview without running a catalog search. Best matches orders by profile score. My profile groups statistics, CVs, companies and folders. Settings groups language, notifications and search setup.


## 3.0.39 · quick-filters

Filters lets you temporarily select work setup, minimum pay in the search units, published salary, minimum fit and ordering. Show results applies the draft. Back cancels. Reset clears temporary overrides. Save search fields as copy explicitly creates a disabled search with the chosen mode and salary fields. Sort and score remain temporary.


## 3.0.40 · digest-actions

Instant alerts link to the website in the message and open the internal job card by button. Digest numbers open the corresponding jobs. Items within each pending batch use profile order and the next scheduled meeting is shown.


## 3.0.41 · collections

Saved jobs links to folders and comparison. Removing a saved mark offers a choice to retain folder membership. Use /folder rename 1 NAME to rename the first folder, or open a folder to delete with confirmation. Company details show profile-filtered matches and your own saved and applied counts.


## 3.0.42 · application-agenda

The interview picker uses your time zone and checks clock changes. Choose a day, time and duration and confirm. /calendar provides paged events and ICS export. /calendar add with an explicit UTC offset is still available for custom times and details. Application reset moved to Settings.


## 3.0.43 · job-evidence

Details prioritizes labelled requirements, responsibilities, optional skills, benefits and hiring steps. Excerpts retain the source language. Full description includes the entire stored text. Why this match distinguishes absent evidence from a confirmed conflict and shows the scoring components.


## 3.0.44 · display-preferences

Use Settings → Display or /display. Choose list, cards or quick review, a density and 3, 5 or 10 results per page. Toggle pay, ranking, skills, source, date and work setup. Save to apply, or reset and save to restore defaults. Eligibility and closure warnings stay visible. During an active browsing session /menu offers Continue browsing. /rank offers separate result and alert thresholds. Closed saved jobs can be removed in bulk after confirmation without changing applications or folders. The owner with local AI enabled can request a translation of a stored description page in the selected interface language. Verify machine translations against the original.
