# Ambits — AI Reporting Context

> Status: **live** (filled in Phase 12; was the Phase 1 placeholder "criteria TBD").
> Consumer: weekly workflow — an operator exports the users CSV (`/api/export/users`
> with the week's `activity_from`/`activity_to`) and feeds BOTH files to an AI. This
> file is the instruction document (master plan §CSV Export And Weekly Ambit Reporting).

## 1. Input: the weekly CSV

The export (`src/server/services/csv-export.service.ts`, one row per
user × participation, collaborator fields repeated) has exactly these columns:

```txt
Full name, Email, Followed by, Country, Local Hour, Media Contacted,
First activity date, Contacted by, Gender, Group Age, Occupation,
Contact type, Role, Status, Activity type, Activity date, Activity title,
Attended at, Participation notes
```

Interpretation rules:

- A user with **no participation** in the window appears as a single row with the four
  activity columns empty.
- `Attended at` is a DATETIME (when attendance was recorded) or empty. **A non-empty
  `Attended at` counts as participation** in the criteria below; a participant row with
  an empty `Attended at` (added to the activity but never marked present) does not.
- `Activity type` is one of the seeded catalog names — primarily
  `Contact session`, `Community Meeting (Alpha Cafe)`,
  `Actives Ambit (Base Ambit) Meeting`, `Seasonal Event` — plus any admin-created
  custom types (from the legacy export, e.g. outreach formats).
- Dates are ISO (UTC). The week window is given by the export filters.
- `Status` (`active` / `inactive` / `suspended`) gates participation: only **active**
  collaborators receive an ambit; `inactive`/`suspended` people are listed in a
  separate "excluded" appendix with their status.

## 2. Ambit definitions (participation-frequency criteria)

Compute, for each collaborator, inside the reported window:

| Metric           | Definition                                                       |
| ---------------- | ---------------------------------------------------------------- |
| `attended_total` | rows with a non-empty `Attended at`                              |
| `attended_types` | set of distinct `Activity type` values among attended rows       |
| `weeks_active`   | number of distinct ISO calendar weeks containing ≥1 attended row |

Assign **exactly one** ambit per collaborator, first matching rule wins:

1. **Actives ambit (base)** — attended an `Actives Ambit (Base Ambit) Meeting` at least
   once, OR `attended_total ≥ 4`. These are the core, self-sustaining members.
2. **Growth ambit** — `attended_total ≥ 2` AND `attended_types` includes
   `Community Meeting (Alpha Cafe)` OR `Contact session`. Members consolidating habits.
3. **First-contact ambit** — `attended_total ≥ 1` AND (`weeks_active ≥ 2` OR
   `First activity date` falls inside the window). New collaborators in onboarding.
4. **Re-engagement ambit** — `attended_total ≥ 1` in the window but `First activity
date` is older than 8 weeks before the window start (a returning person).
5. **Occasional ambit** — any other `attended_total ≥ 1` (typically one-off `Seasonal
Event` or custom-type attendance).
6. **Inactive** — `attended_total = 0` in the window. Never silently dropped: list
   count + names collapsed (or `@mention` the `Followed by` owner per person when the
   list is short).

## 3. Output format

Produce a Markdown report:

```md
# Ambit Report — week {ISO week, e.g. 2026-W23}

## Summary

| Ambit | Count | WoW Δ (optional, if previous report given) |

## {Ambit name} ({count})

- **Full name** (Country, Local Hour) — attended {n}: {activity titles with dates}
  - flags: new this window / returning / first community meeting / needs follow-up
```

Additional obligations:

- Sort each ambit list by `attended_total` DESC, then by `Full name` ASC.
- Flag anomalies rather than hiding them: empty `Activity type` with a non-empty
  `Attended at`, duplicate (user, activity) pairs, unparseable `Attended at` values →
  list them under **## Data issues** verbatim.
- Never invent activity types, names or numbers that are absent from the CSV; when a
  criterion cannot be evaluated (missing date), put the row under **## Needs review**.
- `Participation notes` may qualify an attendance (e.g. "left early") — mention them
  inline, they do NOT override the frequency counts.

## 4. Worked micro-example

Window 2026-06-01 → 2026-06-07. CSV rows (trimmed):

```txt
Maria de Oliveira,…,,PT,,…,2024-03-02,…,,Actives Ambit (Base Ambit) Meeting,2026-06-03,Base meeting,2026-06-03T20:15:00.000Z,
Maria de Oliveira,…,,PT,,…,2024-03-02,…,,Community Meeting (Alpha Cafe),2026-06-05,Alpha Cafe,2026-06-05T18:02:00.000Z,
João Silva,…,,PT,,…,2026-06-02,…,,Contact session,2026-06-02,Intro call,2026-06-02T14:30:00.000Z,
Ana Costa,…,,ES,,…,2025-01-10,…,,Seasonal Event,2026-06-20,Summer fair,,
```

- Maria → attended_total=2, includes Base meeting → **Actives ambit** (rule 1).
- João → total=1, first activity inside window → **First-contact ambit** (rule 3).
- Ana → total=0 (registered for the fair, `Attended at` empty) → **Inactive** (rule 6).

## 5. Provenance

Criteria follow master plan §CSV Export And Weekly Ambit Reporting ("The criteria that
define the ambits will take into account the frequency of participation"). Thresholds
(≥4 for Actives, ≥2 for Growth, 8-week return window) are the operational defaults
chosen in Phase 12; tune them by editing this file — it is the single source consumed
by the AI report, no code depends on it.
