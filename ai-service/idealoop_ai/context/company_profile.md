# Company profile: Northwind Systems (fictional)

> Fictional organisation used for the InnovateX 2026 IdeaLoop AI demo. Edit this file to change
> what the agents treat as "the current scenario". No real company data is used.

## Who we are
- Mid-size IT services and product-engineering company, ~1,200 employees, HQ in Hyderabad with
  delivery centres in Pune and Bengaluru.
- Revenue mix: 70% client services (time-and-material and fixed-bid projects for BFSI and retail
  clients), 30% in-house SaaS products.
- Departments: Dev, QA, DevOps, DBA, PMO, Finance, HR, Admin, Sales.

## Strategic priorities for FY2026-27 (in order)
1. **Engineering productivity and release quality**: fewer production incidents, faster PR
   turnaround, less waiting on shared environments. Target: 30% fewer P1/P2 incidents.
2. **Compliance and data privacy**: we handle BFSI customer data. India's DPDP Act and client
   audits require that production PII (PAN, Aadhaar, phone, email) never reaches lower
   environments unmasked. Audit findings are a board-level risk.
3. **Cloud cost optimisation**: cloud spend grew 40% last year; target a 20% reduction in
   non-production cloud costs.
4. **Revenue leakage and billing accuracy**: invoice disputes with clients delay collections;
   PMO and Finance want billing to match actual effort and leave records.
5. **Responsible AI adoption**: use GenAI where it measurably saves effort, with human review
   for anything that ships to production or clients.

Lower priority: workplace amenities and facilities are handled by the Admin budget through the
quarterly facilities review, not the innovation programme.

## Current technology landscape
- Collaboration: **Microsoft Teams is the official collaboration platform** (company-wide,
  M365 E3). Slack is used only by two QA squads under a legacy licence that ends in Q3.
- Source control and CI/CD: Azure DevOps Repos and Pipelines for most projects, a few GitHub
  Actions repos. Terraform for infrastructure.
- Cloud: Azure (primary). Staging and QA environments run as containers on AKS; there are
  6 shared staging environments for ~14 squads.
- Databases: PostgreSQL and SQL Server; Oracle for two legacy BFSI clients.
- HRMS: Keka (leave and attendance). Billing: client timesheets exported to Excel, then Zoho Books.
- AI: approved access to Azure OpenAI and Anthropic Claude via the internal AI gateway;
  GitHub Copilot is licensed for 300 developers.

## Constraints that affect feasibility
- Innovation fund: up to INR 15 lakh per idea per quarter without CFO sign-off; anything above
  that needs a business case.
- Internal tools team: 6 engineers, usually 50% booked on client escalations.
- Blended internal engineering cost: about INR 1.2 lakh per person-week.
- Any tool touching customer data needs an InfoSec review (2-3 weeks).
- Integrations with client systems need client approval; internal systems are fine.
- Preference for extending existing platforms (Teams, Azure DevOps, AKS) over adding new SaaS.

## What "good" looks like for an idea
- Solves a pain felt by several teams, with a measurable baseline and target.
- Can ship an MVP in 2-6 weeks with the internal tools team.
- Aligns with at least one strategic priority above.
- Has a clear owner department.
