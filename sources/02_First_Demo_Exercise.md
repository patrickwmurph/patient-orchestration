<!-- Source PDF page 1 -->

# Tennr Solutions Consultant First Demo

## The core ask

Northpoint Regional Health wants to improve administrative readiness, reduce repetitive staff work, and prevent avoidable appointment disruptions. Use the separate Prospect Profile Cardiology to form an initial hypothesis about where Tennr could help. Build a working mock that demonstrates the proposed improvement. During the session, use discovery to test your assumptions and adapt your story. Process all ten supplied patients through one implemented workflow. Choose representative patients to explain how the workflow changes someone's work, handles uncertainty, and supports a business outcome. Show at least one exception path. Explain what your mock proves, what remains an assumption, and what you would validate in a pilot. We evaluate the connection between the prospect's problem, your working demonstration, and the result you propose measuring, together with your discovery, technical reasoning, and ownership of the build.

| Format | Preparation | Audience | Deliverable |
|---|---|---|---|
| 75-minute live demo | 3–5 days from receipt; expect 4–8 hours of work | Three interviewers playing Operations, IT and Integrations, and Intake | A working mock built with an AI coding agent and required opening slides that frame your proposed value for Northpoint. |

## Company and prospect context

Tennr helps healthcare providers move patients from referral toward care by organizing incoming documents, extracting relevant information, and supporting insurance, documentation, authorization, and follow-up work. It works alongside existing provider systems and routes cases needing human attention. Northpoint is a fictional hospital-owned cardiology provider. Epic is its clinical system of record. See the Prospect Profile for the operating baseline, measures, and stakeholder priorities; those numbers are fictional exercise assumptions, not Tennr customer results.

## Exercise context

The Tennr Account Executive already met with the prospect. In that intro call, they gave a high-level overview of Tennr to Northpoint and conducted discovery where they got insight into some of Northpoint’s KPI’s. The next call (this exercise) the SC is getting looped in to lead a value workshop and tailored demo for how Tennr can help Northpoint solve their operational challenges.

## Your value hypothesis

Start with a specific problem, the staff action your workflow would change, and an outcome Northpoint could measure. State what the supplied baseline supports and where you need discovery. Ask who owns follow-up, which cases cause delays, how sites vary, and what success would look like. Revise the hypothesis when the prospect's answers change it. Bounded estimates are welcome when assumptions and limits are explicit; do not present a financial return or recovered revenue as proven.

## What you will receive

- A short Tennr primer that serves as the common product baseline for this exercise.

- The Cardiology prospect profile.

- Ten synthetic patient PDFs.

- Fictional Cardiology Sample Payer Rules and Clinical Priority Protocol.

---

<!-- Source PDF page 2 -->

The people in the room know more about Northpoint than the brief does. You can use public research to enrich your approach; no undisclosed product knowledge or healthcare trivia is required.

## What to build

Use Claude Code, Codex, or another agentic coding tool, plus your own development tools. No Tennr sandbox or paid hosting is needed. Build a small, reliable working mock: ingest or load the supplied patient evidence, create structured records, apply shared decision and routing logic, show a work queue, handle a blocked or uncertain action, and record a working mocked downstream handoff. An integration stub is enough when it exists, works, and you can show the output it records. Run all ten patients through the same implemented logic. Patient-specific stored answers alone do not demonstrate that logic. You may extract and verify data during preparation; live OCR or live model calls are not required. Preserve combined-PDF page references and disclose manual corrections. Prioritize dependable behavior over elaborate UI polish. Hosting and visual polish earn no extra credit by themselves. The queue or a patient detail view should expose clinical priority, exact plan, requested procedure, PA requirement, evidence assessment, next action and human owner, and separate identity and coverage states. Show the supplied rule and document/page evidence behind important decisions. Escalate clinical review separately from administrative authorization work. Choose representative cases during the live demonstration; the panel may ask you to inspect another case. Show at least one exception path and a downstream handoff with the applicable gates. Do not invent approval or clearance evidence. The packets do not establish a payer approval or receiving-clinic clearance. You may add explicitly labeled mock clinician decisions or payer responses, each with an actor, timestamp, and audit entry, to demonstrate a transition. Keep these events separate from PDF source evidence. A PA-required scheduling handoff waits for simulated approval and all other applicable gates; a no-PA case still needs identity, coverage, evidence, and clinical checks. For an EHR or billing handoff, identify the specific work item and applicable gates. No real integration or new clinical treatment decision is required. Be ready to explain how you directed your AI coding agent, a mistake you found and corrected, how you verified the behavior, what is simulated, and what production operation would require. You do not need to submit source code, a README, or a recording. Opening slides are required. Use them to frame Northpoint's operational problem, the staff work your proposed workflow changes, the outcome Northpoint could measure, and your key assumptions. Use discovery to test and refine that framing, then show how the working mock supports it. We assess your value framing as well as the working demonstration; a long deck is not expected.

## The session

| Minutes | Segment | What happens |
|---|---|---|
| 0–5 | Setup | We introduce ourselves in prospect roles and confirm screen sharing. |
| 5–15 | Opening | Share your initial business hypothesis and where the workflow fits; ask relevant discovery questions. |
| 15–50 | Demo with discovery | Lead with representative cases. Show the ten-patient workflow, working behavior, staff action, exceptions, assumptions, and how Northpoint could test the value in a pilot. We may interrupt or push back. |
| 50–65 | Demo and build debrief | We leave prospect roles. Keep the mock available and discuss build ownership, verification, and feasibility. |
| 65–75 | Your questions | Ask about the role and team. |

---

<!-- Source PDF page 3 -->

## What we are looking for

- Discovery and business judgment: Use the overview, ask about actual pain and priorities, and test

assumptions.

- Demo ownership: Connect working behavior to a change in staff work and a plausible business outcome;

adapt when the room gives you new information.

- Architecture: Explain data flow, system boundaries, ownership, failure handling, and production

dependencies plainly.

- AI-assisted building: Direct and verify agent output, and own the behavior you demonstrate.

- Stakeholder communication: Make the proposed value and tradeoffs clear to Operations, Intake, and IT.

- Learning: Apply the supplied concepts accurately and say what remains uncertain.

We do not expect a pixel-perfect Tennr clone or a long deck.

## Logistics

Bring your laptop and be ready to screen share.
