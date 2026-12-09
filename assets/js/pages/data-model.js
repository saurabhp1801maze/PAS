/* Reference / Data model. The relational schema behind the aggregate: the entity map, then a
   column spec per table. Row counts and the live-shape panel are read from the seeded book, so
   the screen shows the schema next to the data actually sitting in it. */
(function () {
  "use strict";
  var PAS = window.PAS, ui = PAS.ui;

  var ERD = [
    "parties ──┐",
    "          │ holder_party_id",
    "producers ┼──► policies ──1:N──► policy_terms ──1:1──► binders ──1:N──► subjectivities",
    "          │        │                  │",
    "          │        │ policy_id        │ policy_term_id",
    "          │        ▼                  ▼",
    "          │  transactions (ledger)   documents",
    "          │        │",
    "          │        │ transaction_id",
    "          │        ▼",
    "          │  domain_events (outbox)",
    "          │",
    "          │  policies ──1:N──► claims ──1:N──► claim_movements (reserve changes, payments)",
    "          │  policies ──1:N──► invoices (frozen at generation, FK → transactions)",
    "          └──────────────────────────────► [endorsement_details]",
    "                                           [renewal_details]",
    "                                           [cancellation_details]",
    "                                           [reinstatement_details]",
  ].join("\n");

  var TABLES = [
    {
      name: "policies",
      note: "The aggregate identity. Stable for the policy's whole life, independent of term.",
      why: "Renewals must not change this row — that is what policy_terms is for.",
      erd: "policy (Module 10, p.14)",
      cols: [
        ["policy_id", "PK", "Business key such as POL-2026-00311. Never reused."],
        ["holder_party_id", "FK → parties", "The named insured."],
        ["producer_id", "FK → producers", "Broker or channel that placed it. Null for Direct."],
        ["product_code", "enum", "Commercial Property, Comprehensive Auto, Home Owners, Marine Cargo."],
        ["current_status", "enum", "Referred / Bound / Active / Cancelled / Non-renewed / Expired."],
        ["current_term_id", "FK → policy_terms", "Denormalised pointer to the live term, for fast reads."],
        ["created_at", "timestamptz", ""],
      ],
    },
    {
      name: "policy_terms",
      note: "One row per term. A renewal inserts a new row rather than mutating the old one.",
      why: "This is what keeps every past term queryable exactly as it was priced.",
      erd: "policy_term (Module 10, p.14)",
      good: "Implemented. A renewal closes the old term (status Renewed, its own dates and premium kept) and opens a new one pointing back at it. Terms older than every recorded renewal show no premium, because none was ever recorded.",
      cols: [
        ["term_id", "PK", "POL-…-T1, POL-…-T2. Stable across reads."],
        ["policy_id", "FK → policies", ""],
        ["prior_term_id", "FK → policy_terms, nullable", "The term this one renewed. Null for term 1."],
        ["term_number", "int", "1, 2, 3… increments on renewal."],
        ["renewal_txn_id", "FK → transactions, nullable", "The Renewal ledger row that opened this term."],
        ["closed_at", "date, nullable", "When a renewal closed this term."],
        ["effective_date", "date", "Start of this term."],
        ["expiration_date", "date", "End of this term."],
        ["premium", "decimal", "Annual premium for this term specifically."],
        ["sum_insured", "text / decimal", "Kept as entered — some products carry a formatted limit, others a bare ACV."],
        ["status", "enum", "Mirrors the policy status at the time this was the live term."],
      ],
    },
    {
      name: "binders / subjectivities",
      note: "The provisional-cover bridge between Bind and Issue.",
      why: "A binder puts cover in force before the contract is formally issued; a subjectivity is a condition that must be met before it can be.",
      cols: [
        ["binder_id", "PK", ""],
        ["policy_term_id", "FK → policy_terms", ""],
        ["binder_number / bound_on / expiry_date", "text, date, date", "Binders typically run 30 days."],
        ["subjectivity_id", "PK", "One row per outstanding condition."],
        ["label / met", "text / bool", "Issue is blocked while any row is unmet."],
        ["met_at / met_by", "timestamptz / FK", "Who satisfied it and when."],
      ],
    },
    {
      name: "transactions",
      note: "The append-only ledger. The busiest table in the schema and the one every decision screen writes to.",
      why: "Never updated in place except to move status along. Corrections are new compensating rows.",
      erd: "policy_transaction (Module 10, p.14)",
      cols: [
        ["transaction_id", "PK", ""],
        ["policy_id", "FK → policies", ""],
        ["term_number", "int", "The term the row was written in. Rows written before this column existed are placed by their business date."],
        ["seq", "int", "Monotonic per policy. Never reused, never resequenced."],
        ["type", "enum", "Submission / Underwriting / Bind / Issuance / Endorsement / Cancellation / Reinstatement / Renewal / Servicing."],
        ["status", "enum", "Pending → Completed | Rejected. A completed transaction is final."],
        ["effective_date", "date", "Business date the change applies from."],
        ["recorded_at", "timestamptz", "System date it was entered. Bitemporal pair with effective_date."],
        ["initiated_by", "enum", "Insured / Broker-Producer / Underwriter / System."],
        ["channel", "text", "Self-service portal, Broker portal, Phone, Email, Internal review…"],
        ["submitted_on", "date", "When the originating request arrived. May predate recorded_at."],
        ["title / detail", "text", "Human-readable summary shown on desks and the ledger."],
        ["meta", "jsonb", "Type-specific payload. Normalised detail tables exist alongside it for reporting joins, not instead of it."],
        ["reverses_transaction_id", "FK, nullable", "In the ERD; always empty here, because nothing in the prototype is reversed."],
        ["approved_by_user_id", "FK → users, nullable", "Who decided it. Has no source today — there is no identity in the app."],
      ],
    },
    {
      name: "documents",
      erd: "document / document_version (Module 15, p.19)",
      note: "Versioned artefacts. Metadata only — the bytes live in Blob Storage.",
      why: "Version increments per regeneration of the same document name, so the pack held on any past date is reconstructible.",
      cols: [
        ["document_id", "PK", ""],
        ["policy_id / policy_term_id", "FK", "policy_term_id is nullable — a cancellation notice is not term-scoped."],
        ["name / type", "text / enum", "Schedule, Certificate, Notice."],
        ["version", "int", "Increments per regeneration of the same name."],
        ["blob_uri", "text", "Pointer into Blob Storage."],
        ["generated_at", "timestamptz", ""],
      ],
    },
    {
      name: "claims",
      note: "One row per claim, attached to its policy.",
      why: "The loss date decides which term's cover the claim is checked against.",
      erd: "claim (Module 11, p.15)",
      good: "Implemented. Incurred, paid and reserved are derived from claim_movements, never typed over.",
      cols: [
        ["claim_id", "PK", "CLM-…-1, CLM-…-2."],
        ["policy_id", "FK → policies", ""],
        ["term_number", "int, nullable", "The term in force on the loss date."],
        ["loss_date / reported_on", "date", "Seed claims only record a report date, which is used as the loss date."],
        ["type / status", "text / enum", "Open or Closed."],
        ["incurred / paid / reserved", "decimal (derived)", "paid + reserved = incurred, always."],
      ],
    },
    {
      name: "claim_movements",
      note: "Every reserve change and payment on a claim, in order. Rows are only ever added.",
      why: "Reserves are a ledger of movements, not one overwritten number — that is what lets you say what the reserve was on any date.",
      erd: "reserve_transaction + claim_payment (Module 11, p.15)",
      good: "Implemented. A payment cannot exceed the open reserve, and every change needs a reason. Seed claims had only totals, so their movements were rebuilt once and are marked as seed data.",
      cols: [
        ["movement_id", "PK", ""],
        ["claim_id", "FK → claims", ""],
        ["kind", "enum", "reserve or payment."],
        ["change / balance_after", "decimal", "Reserve rows: the change and the reserve after it."],
        ["amount / payee", "decimal / text", "Payment rows."],
        ["reason / user / date", "text / text / date", "Who did it, when and why."],
      ],
    },
    {
      name: "invoices",
      note: "An invoice as issued, stored when it is generated.",
      why: "An invoice is a record of what was sent. Before this, the invoice page recalculated from the live policy, so a later endorsement or transfer changed an invoice that had already gone out.",
      erd: "invoice / invoice_line (Module 12, p.16)",
      good: "Implemented. The issued payload is stored on the document and points at the ledger row that billed it. Invoices generated before this change are labelled as recalculated.",
      cols: [
        ["invoice_id", "PK", "INV-…-1."],
        ["policy_id / term_number", "FK / int", ""],
        ["transaction_id", "FK → transactions", "The Invoice generated ledger row."],
        ["payload", "jsonb", "Line items, remittance and parties exactly as issued."],
        ["frozen_at", "timestamptz", "When it was issued."],
      ],
    },
    {
      name: "domain_events",
      note: "The outbox table backing the transactional-outbox pattern.",
      erd: "business_event (Module 16, p.20)",
      warn: "Documented here as the target, not implemented — nothing in the app writes outbox rows yet.",
      why: "Lets the system publish reliably without a distributed transaction across the database and the message broker.",
      cols: [
        ["event_id", "PK", "Consumers key their idempotency check on this."],
        ["transaction_id", "FK → transactions", "The write that produced this event."],
        ["event_type", "text", "policyEndorsed, policyRenewed, transactionApproved…"],
        ["event_version", "int", "Envelope schema version."],
        ["aggregate_type / aggregate_id", "text", '"policy" / policy_id.'],
        ["tenant_id", "uuid", "Multi-tenant scoping."],
        ["payload", "jsonb", "The response body the API returned for this write."],
        ["occurred_at", "timestamptz", ""],
        ["dispatched_at", "timestamptz, nullable", "Set once the relay has published. Null rows are what the relay polls for."],
      ],
    },
  ];

  function render() {
    var policies = PAS.getPolicies();
    var txnCount = policies.reduce(function (t, p) { return t + p.history.length; }, 0);
    var docCount = policies.reduce(function (t, p) { return t + (p.documents || []).length; }, 0);
    var termCount = policies.reduce(function (t, p) { return t + (p.terms || []).length; }, 0);
    var claimCount = policies.reduce(function (t, p) { return t + (p.claims || []).length; }, 0);
    var moveCount = policies.reduce(function (t, p) { return t + (p.claims || []).reduce(function (s, c) { return s + (c.movements || []).length; }, 0); }, 0);
    var binderCount = policies.filter(function (p) { return p.binder; }).length;

    var page = ui.h("div", {});
    page.appendChild(ui.pageHeader({
      icon: "database", tone: "blue", title: "Data model",
      sub: "The relational schema behind the policy aggregate",
      what: "Ten core tables, plus four per-flow detail tables written only by their own desk. Each table names the Veridex One L3 v4.25 table it corresponds to, and the panel further down lists every PAS table in that ERD.",
      why: "The shape of this schema is what makes the append-only and bitemporal guarantees possible.",
    }));

    page.appendChild(ui.kpiRow([
      { label: "Policies", value: policies.length, tip: "Rows in the seeded book." },
      { label: "Terms", value: termCount, tone: "blue", tip: "policy_terms rows across the book — one per term, including closed ones." },
      { label: "Claims", value: claimCount, tone: "red", tip: "Claims across the book." },
      { label: "Claim movements", value: moveCount, tip: "Reserve changes and payments behind the claim totals." },
      { label: "Ledger rows", value: txnCount, tone: "violet", tip: "Transactions across every policy." },
      { label: "Documents", value: docCount, tip: "Versioned artefacts on file." },
      { label: "Binders", value: binderCount, tone: "amber", tip: "Policies currently in provisional cover." },
    ]));

    var erdPanel = ui.panel({
      title: "Entity map",
      what: "How the core tables relate.",
      why: "Everything hangs off policies; the ledger and the outbox are the two append-only branches.",
    }, []);
    erdPanel.querySelector(".panel-body").appendChild(ui.codeBlock(ERD));
    /* codeBlock JSON-stringifies objects; a raw string needs the text set directly. */
    erdPanel.querySelector(".code-block").textContent = ERD;
    page.appendChild(erdPanel);

    TABLES.forEach(function (t) {
      var p = ui.panel({ title: t.name, what: t.note, why: t.why, pad: 0 }, []);
      var body = p.querySelector(".panel-body");
      if (t.erd) body.appendChild(ui.h("div", { class: "faint-note", style: { padding: "9px 13px 0" } }, "Veridex v4.25: " + t.erd));
      body.appendChild(ui.dataTable({
        columns: ["Column", { label: "Type", what: "Storage type and any key relationship." }, "Notes"],
        rows: t.cols.map(function (c) {
          return [ui.h("span", { class: "cell-id" }, c[0]), ui.h("span", { class: "mono" }, c[1]), c[2]];
        }),
        wrapCells: true,
      }));
      if (t.good) {
        var g = ui.h("div", { class: "mt-13" });
        g.appendChild(ui.callout("good", t.good));
        body.appendChild(g);
      }
      if (t.warn) {
        var w = ui.h("div", { class: "mt-13" });
        w.appendChild(ui.callout("bad", t.warn));
        body.appendChild(w);
      }
      page.appendChild(p);
    });

    /* --- what is still different from the Veridex ERD, stated plainly --- */
    var gapPanel = ui.panel({
      title: "Still different from the Veridex v4.25 ERD",
      what: "Gaps this prototype has not closed, and what each one means.",
      why: "These are simplifications for a screens-and-flows prototype. None of them changes a number the app shows today, but each would need closing before this model could stand in for the real one.",
      pad: 0,
    }, []);
    gapPanel.querySelector(".panel-body").appendChild(ui.dataTable({
      columns: ["Area", "Prototype today", "Veridex v4.25", "What it means"],
      rows: [
        ["Party details", "Parties have stable ids (one per name across the book) but no addresses, tax ids or contacts.", "party, party_identifier, party_address (Module 2, p.6)", "policy_party.mailing_address_id is always empty, and two different companies with the same name would share one id."],
        ["Tenancy", "One tenant; the org is the administering MGA, or the carrier when direct.", "tenant_id and org_id on every business row", "Ids are derived, not issued by a tenant service."],
        ["Coverage limits", "One aggregate sum insured per term, on the limit bucket.", "policy_coverage.limit_json / deductible_json", "Per-coverage limits and deductibles are empty unless the imported quote states them."],
        ["Additional interests and filings", "Sample lenders and state filings, worked out from each policy.", "policy_additional_interest, policy_filing_action", "No screen records a new lender or filing; they are illustrations, not entered data."],
        ["Premium audit exposures", "One reported and audited line where the audit states them.", "policy_audit_exposure (Module 10, p.14)", "No class-by-class payroll or sales schedule."],
        ["Risk", "A flat risk object on the policy.", "risk_version, risk_object, typed extensions (Modules 5–6, p.9–10)", "Vehicles and drivers are not tracked across endorsements."],
        ["Rating", "Premium is a stored number.", "rating_result, rating_snapshot (Module 8, p.12)", "There is no record of how a premium was calculated."],
        ["Claims", "Movements per claim; one indemnity reserve.", "claim_exposure, coverage_determination (Module 11, p.15)", "No split by coverage or claimant, and no coverage-decision history."],
        ["Billing", "Frozen invoices; no payments.", "installment_schedule, payment, payment_allocation (Module 12, p.16)", "No record of what has been paid or is still owed."],
        ["Commission", "Calculated when shown.", "commission_schedule, commission_transaction (Module 13, p.17)", "No stored commission per payee."],
        ["Identity and approvals", "No logins; approver is a chosen name.", "tenant_user, approval_request (Modules 1A, 16)", "Approvals record a name, not a verified user."],
        ["Outbox", "Documented only.", "business_event (Module 16, p.20)", "No events are published."],
      ],
      wrapCells: true,
    }));
    page.appendChild(gapPanel);

    /* --- every PAS table in the ERD, with rows across the whole book --- */
    var counts = {}, kinds = {}, modules = {};
    policies.forEach(function (pol) {
      PAS.pasRecordTables(pol).forEach(function (t) {
        counts[t.name] = (counts[t.name] || 0) + t.rows.length;
        kinds[t.name] = t.kind;
        modules[t.name] = t.module;
      });
    });
    var pasPanel = ui.panel({
      title: "PAS tables in the Veridex v4.25 ERD",
      what: "All " + PAS.PAS_ERD_TABLE_NAMES.length + " tables in the ERD's PAS schema (Modules 9, 10 and 27), with how many rows the book holds in each. Every row carries tenant_id and org_id.",
      why: "Recorded tables are written when a change is saved. Derived tables are built from data already stored, so they cannot disagree with it. Open any policy to see its rows, each on the tab that owns it (cover, parties, transactions, terms, premium, quote, documents).",
      pad: 0,
    }, []);
    pasPanel.querySelector(".panel-body").appendChild(ui.dataTable({
      columns: ["Table", "ERD module", "Kind", "Rows across the book"],
      rows: PAS.PAS_ERD_TABLE_NAMES.map(function (n) {
        return [ui.h("span", { class: "cell-id" }, n), modules[n] || "—", ui.pill(kinds[n] === "Recorded" ? "blue" : "gray", kinds[n] || "—"), String(counts[n] || 0)];
      }),
    }));
    page.appendChild(pasPanel);

    /* --- what the app actually holds in memory, next to the schema above --- */
    var shapePanel = ui.panel({
      title: "The live shape, for comparison",
      what: "One policy from the seeded book, as the browser actually holds it.",
      why: "The prototype keeps policy, live term and risk factors on one object, with term rows, claims and documents nested under it. The schema above is how the API and database would present the same data.",
    }, []);
    var sample = policies.find(function (p) { return p.binder; }) || policies[0];
    shapePanel.querySelector(".panel-body").appendChild(ui.codeBlock({
      id: sample.id,
      holder: sample.holder,
      product: sample.product,
      status: sample.status,
      effectiveDate: sample.effectiveDate,
      expirationDate: sample.expirationDate,
      premium: sample.premium,
      termNumber: sample.termNumber,
      terms: "[" + (sample.terms || []).length + " term rows]",
      claims: "[" + (sample.claims || []).length + " claims]",
      producer: sample.producer,
      sumInsured: sample.sumInsured,
      risk: sample.risk,
      binder: sample.binder,
      documents: "[" + (sample.documents || []).length + " document rows]",
      history: "[" + sample.history.length + " ledger rows]",
    }));
    page.appendChild(shapePanel);

    var root = document.getElementById("page-content");
    root.innerHTML = "";
    root.appendChild(ui.screen("data-model", page));
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", render);
  else render();
})();
