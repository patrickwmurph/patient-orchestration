<!-- Source PDF page 1 -->

# Tennr Primer for Interview Candidates

This primer is the common product baseline for the interview. Read it first, then the prospect profile, exercise brief, sample rules, and patient PDFs. Public research can add context, but the interview does not require product knowledge beyond this primer and the supplied exercise materials. Use discovery to test how a proposed workflow would fit Northpoint.

## What Tennr Does

Tennr helps provider teams move a patient from referral or order toward care. It reads incoming documents, turns relevant details into structured data, and helps staff check whether the record is ready for the next step. It can support insurance, qualification, prior authorization, and follow-up work while routing exceptions to people. Tennr sits alongside the systems a provider already uses and passes information to those systems.

## Where It Fits

Referral or order arrives by fax, email, portal, or an EHR work queue → Intake Operations sorts pages and extracts patient, insurance, clinical, and order details → Insurance Benefits Manager checks coverage and benefits; Qualification Review Engine checks the supporting documentation against relevant requirements → a workflow decides or routes the case, with Prior Authorization Manager supporting authorization work when needed → the result is handed to an EHR, billing, or scheduling workflow. Communications Coordinator can help request missing information and keep parties informed along the way. The exact sequence varies by prospect and service. Treat the names below as the product areas relevant to this exercise, not a promise that every customer uses every product.

| Product / SKU | What it does | What a prospect would see |
|---|---|---|
| Intake Operations | Collects and organizes incoming documents, extracts key fields, validates them, and prepares an order or referral for downstream work. | A packet grouped by patient and order, structured fields, and a work item when a field needs review. |
| Insurance Benefits Manager | Checks eligibility and benefits, including deeper benefits investigation when needed. | Coverage status and benefit details tied to the case. |
| Qualification Review Engine | Compares the documentation in a case with coverage or medical-necessity criteria and identifies gaps. | A supported qualification view with the evidence present and information still needed. |
| Prior Authorization Manager | Helps assemble, submit, and track prior authorization requests with payers. | A request and its status, with the supporting documents and follow-up work visible. |
| Communications Coordinator | Supports outreach to patients and providers to gather information or report status via agentic phone calling, automated faxes, and agentic text messages. | A missing-information request or status update linked to the referral. |

## Exceptions Matter

An incomplete or inconsistent case should not quietly pass as ready. In a Tennr-style workflow, the record is flagged with a specific reason and routed to a human queue with the document and field context needed to resolve it. Your mock should show this behavior and should make clear what downstream step is held until the issue is resolved.

---

<!-- Source PDF page 2 -->

## What Tennr Is Not

Tennr is not the provider's EHR, billing system, or clearinghouse. It is not a patient chatbot or an RPA screenscraper. Your demo should show a believable handoff to existing systems rather than replace them.

## Key Terms

| Term | Plain meaning |
|---|---|
| Referral | A request from one clinician or organization for another to evaluate or treat a patient. |
| Order | A clinician's instruction for a test, service, equipment, or treatment. |
| Prior authorization (PA) | Payer approval that may be required before a service is covered. |
| Eligibility & benefits (E&B) | A check of whether coverage is active and what a plan says about a service. |
| Payer | The health plan or insurer that processes the covered claim. |
| Clearinghouse | A service that exchanges and checks claim-related transactions between providers and payers. |
| EHR | Electronic health record: the provider's clinical system of record. |
| CPT/HCPCS | Common code sets used to identify medical procedures, services, and supplies. |

## Resources

- Tennr company website (https://www.tennr.com/) — company and platform overview.

- Tennr product overview (https://www.tennr.com/product) — workflow and product context.

- Tennr for hospitals and health systems (https://www.tennr.com/solutions/health-systems) — referral and

operational context. This primer is a simplified interview aid; ask about any detail you would need to validate with a real prospect
