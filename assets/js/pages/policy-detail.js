/* Ported from PolicyDetailPage in the original App.jsx. Click-through tabs — cover, money split,
   vehicles, every lifecycle decision, documents, ledger — rather than one long scrolling page, so
   each section stays a manageable size and the URL (?tab=) still names where you are. */
(function () {
  "use strict";
  var PAS = window.PAS, ui = PAS.ui;

  var RISK_LABELS = {
    claimFreeYears: "Claim-free years", otherClaims: "Other claims (non-fault)", atFaultClaims: "At-fault claims",
    priorCancellations: "Prior cancellations", nonPayment: "Non-payment history", newBusiness: "New business",
    infoPending: "Information pending",
  };

  var ACTIVITY_LABEL = {
    Issuance: "Issuance", Underwriting: "Underwriting decision", Endorsement: "Endorsement",
    Renewal: "Renewal", Cancellation: "Cancellation", Reinstatement: "Reinstatement",
    Transfer: "Transfer", Servicing: "Servicing note",
  };

  function money(n) { return PAS.money(n); }
  function pct(x) { return (Math.round(x * 1000) / 10) + "%"; }

  function sectionHead(title, sub) {
    var head = ui.h("div", { class: "kpi-section-head", style: { marginTop: "4px" } }, [
      ui.h("span", { class: "kpi-section-label" }, title),
    ]);
    if (sub) head.appendChild(ui.h("span", { class: "kpi-section-sub" }, sub));
    return head;
  }
  function section(id, title, sub, body) {
    var wrap = ui.h("section", { class: "pd-section", id: "pd-" + id }, [sectionHead(title, sub)]);
    (Array.isArray(body) ? body : [body]).forEach(function (n) { wrap.appendChild(n); });
    return wrap;
  }

  function render() {
    var sp = new URLSearchParams(location.search);
    var root = document.getElementById("page-content");
    root.innerHTML = "";
    var policy = PAS.getPolicy(sp.get("policy"));
    if (!policy) { root.appendChild(ui.h("div", { class: "faint-note" }, "Policy not found.")); return; }
    var tab = sp.get("tab") || "cover";

    var page = ui.h("div", {});
    page.appendChild(ui.backLink("Policy register", function () { location.href = "registry.html"; }));
    page.appendChild(ui.recordHead(policy));
    var overviewKpis = ui.kpiRow([
      { label: "Term", value: PAS.fmtDate(policy.effectiveDate) + " → " + PAS.fmtDate(policy.expirationDate), tip: "Current coverage period." },
      { label: "Premium", value: PAS.money(policy.premium), tip: "Annual written premium." },
      { label: "Sum insured", value: policy.sumInsured || "—", tip: "Total limit of indemnity." },
      { label: "Transactions", value: policy.history.length, tip: "Entries in the append-only ledger." },
      { label: "Documents", value: (policy.documents && policy.documents.length) || 0, tip: "Stored document versions." },
    ]);
    overviewKpis.classList.add("pd-overview-kpis");
    page.appendChild(overviewKpis);

    var fleet = PAS.vehicleFleetFor(policy);
    /* A quote-imported policy's real driver roster (issuedQuoteMeta.drivers — name/DOB/DL number/
       license class/experience/verification status) is a genuinely different, richer shape than
       the synthetic hash-generated fleet above, and most imported LOBs (e.g. Commercial Trucking)
       don't match vehicleFleetFor's "Comprehensive Auto" gate anyway. Kept as its own tab rather
       than forced into vehicleCard's make/model/VIN shape, which has no real data to show here. */
    var importedDrivers = policy.quote && policy.quote.issuedQuoteMeta && Array.isArray(policy.quote.issuedQuoteMeta.drivers) && policy.quote.issuedQuoteMeta.drivers.length
      ? policy.quote.issuedQuoteMeta.drivers : null;

    var tabDefs = [
      ["cover", "Cover"],
      ["parties", "Parties"],
      ["financial", "Financial performance"],
      ["distribution", "Where the premium goes"],
    ];
    if (fleet) tabDefs.push(["vehicles", fleet.isFleet ? "Vehicles & drivers" : "Vehicle & drivers"]);
    if (importedDrivers) tabDefs.push(["drivers", "Drivers"]);
    tabDefs.push(
      ["claims", "Claims & risk"],
      ["activity", "Activity & decisions"],
      ["documents", "Documents"],
      ["ledger", "Transaction ledger"],
      ["terms", "Term history"],
      ["records", "Policy records"],
      ["xref", "Cross-references"]
    );

    var sectionFns = {
      cover: coverSection, parties: partiesSection, financial: financialSection, distribution: distributionSection,
      claims: function (p) { return claimsSection(p, render); }, activity: activitySection, ledger: ledgerSection, terms: termsSection,
      xref: xrefSection,
      records: function (p) { return recordsSection(p, render); },
      documents: function (p) { return documentsSection(p, render); },
    };
    if (fleet) sectionFns.vehicles = function () { return vehiclesSection(fleet); };
    if (importedDrivers) sectionFns.drivers = function () { return driversSection(importedDrivers); };
    var activeTab = sectionFns[tab] ? tab : "cover";

    var tabsRow = ui.h("div", { class: "tabs pd-tabs", role: "tablist" });
    tabDefs.forEach(function (td) {
      var btn = ui.h("button", { class: "tab-btn" + (activeTab === td[0] ? " active" : ""), role: "tab", "aria-selected": activeTab === td[0] ? "true" : "false" }, td[1]);
      btn.addEventListener("click", function () { location.href = "policy-detail.html?policy=" + encodeURIComponent(policy.id) + "&tab=" + td[0]; });
      tabsRow.appendChild(btn);
    });
    page.appendChild(tabsRow);
    page.appendChild(sectionFns[activeTab](policy));

    root.appendChild(ui.screen("detail", page));
  }

  /* ================= financial performance ================= */
  function financialSection(policy) {
    var claims = policy.claims || [];
    var incurred = claims.reduce(function (s, c) { return s + (c.incurred || 0); }, 0);
    var openReserve = claims.filter(function (c) { return c.status === "Open"; }).reduce(function (s, c) { return s + (c.reserved || 0); }, 0);
    var f = PAS.bookFinancials([policy]);
    var lossRatio = PAS.lossRatio([policy]);
    var lossTone = lossRatio >= 0.85 ? "red" : lossRatio >= 0.6 ? "amber" : "green";
    var combinedTone = f.combinedRatio >= 1 ? "red" : f.combinedRatio >= 0.95 ? "amber" : "green";
    return section("financial", "Financial performance", "Earned basis, as of today", [
      ui.kpiRow([
        { label: "Earned premium", value: PAS.moneyShort(f.earnedPremium), tone: "blue", tip: "This policy's share of premium actually on risk to date, across its whole life." },
        { label: "Incurred claims", value: PAS.moneyShort(incurred - openReserve), tone: "red", tip: "Claims actually paid out, of " + claims.length + " claim" + (claims.length === 1 ? "" : "s") + " on file — reserved amounts are shown separately, in Open reserves." },
        { label: "Open reserves", value: PAS.moneyShort(openReserve), tone: "amber", tip: "Set aside for claims not yet closed. Open reserves + Incurred (paid) = total incurred claims, the figure Loss ratio is actually computed from." },
        { label: "Loss ratio", value: pct(lossRatio), tone: lossTone, tip: "Incurred ÷ earned premium — the earned, not written, basis." },
        { label: "Combined ratio", value: pct(f.combinedRatio), tone: combinedTone, tip: pct(lossRatio) + " loss ratio + " + pct(f.expenseRatio) + " acquisition cost." },
      ]),
    ]);
  }

  /* ================= where the premium goes ================= */
  /* Three paid parties, not four: Broker (retail commission), MGA facility (the override —
     everything left after the broker's cut), and Carrier (what's left of premium once commission
     is carved out; this app calls the same field "Reinsurer" on the entity-book pages). No
     separate "Vikram & Sons platform margin" line — Vikram & Sons's revenue is a portfolio-level P&L question
     (PAS.bookFinancials' netCommission, what the Dashboard reports), not a party on any one
     transaction, so it doesn't belong in a per-policy "who gets paid" view. */
  function distributionSection(policy) {
    var rate = PAS.commissionRateOf(policy);
    var direct = PAS.isDirect(policy);
    var gross = policy.premium * rate;
    var brokerShare = direct ? 0 : gross * PAS.BROKER_COMMISSION_SHARE;
    var mgaShare = gross - brokerShare;
    var carrierRetention = policy.premium - gross;
    var carrierPct = policy.premium ? carrierRetention / policy.premium : 0;
    var brokerPct = policy.premium ? brokerShare / policy.premium : 0;
    var mgaPct = policy.premium ? mgaShare / policy.premium : 0;

    var bar = ui.h("div", { class: "split-bar" }, [
      ui.h("div", { class: "split-seg carrier", style: { width: (carrierPct * 100) + "%" } }, carrierPct > 0.12 ? pct(carrierPct) : ""),
      ui.h("div", { class: "split-seg broker", style: { width: (brokerPct * 100) + "%" } }, brokerPct > 0.06 ? pct(brokerPct) : ""),
      ui.h("div", { class: "split-seg mga", style: { width: (mgaPct * 100) + "%" } }, mgaPct > 0.06 ? pct(mgaPct) : ""),
    ]);

    function legendItem(dotClass, name, value, sub) {
      return ui.h("div", { class: "split-legend-item" }, [
        ui.h("span", { class: "split-legend-dot " + dotClass }),
        ui.h("span", { class: "split-legend-name" }, name),
        ui.h("div", { class: "split-legend-val" }, value),
        ui.h("div", { class: "split-legend-sub" }, sub),
      ]);
    }
    var legend = ui.h("div", { class: "split-legend" }, [
      legendItem("carrier", "Carrier / reinsurer", money(carrierRetention), pct(carrierPct) + " · " + (policy.carrier || "—")),
      legendItem("broker", "Broker commission", money(brokerShare), direct ? "Direct business — no broker to pay" : pct(brokerPct) + " of premium · " + policy.producer),
      legendItem("mga", "MGA commission", money(mgaShare), pct(mgaPct) + " of premium · " + (policy.mga || "no MGA on this policy")),
    ]);

    var panel = ui.panel({ title: "Premium split", what: "Who is actually paid on this policy's written premium." }, []);
    var body = panel.querySelector(".panel-body");
    body.appendChild(bar);
    body.appendChild(legend);
    body.appendChild(ui.h("div", { class: "faint-note", style: { marginTop: "10px" } },
      "Gross commission " + money(gross) + " (" + pct(rate) + " of premium, this product's rate) splits " +
      Math.round(PAS.BROKER_COMMISSION_SHARE * 100) + "/" + Math.round((1 - PAS.BROKER_COMMISSION_SHARE) * 100) +
      " broker/MGA. That MGA figure is the same 45%-of-commission bucket the portfolio Dashboard and the MGA pages report as Vikram & Sons's own net revenue (PAS.bookFinancials' netCommission) — recharacterized here as the named MGA facility's override, since that's the party actually paid in a real distribution chain. The two views disagree on whose money this is; the MGA list/detail pages still show $0 commission for MGA facilities. Reconciling that needs a decision on whether this is Vikram & Sons's margin or an MGA override, not just a label change on this one page."));

    return section("distribution", "Where the premium goes", money(policy.premium) + " written premium, split by who is actually paid on it", panel);
  }

  /* ================= cover ================= */
  function coverSection(policy) {
    var panel = ui.panel({ title: "Cover", what: "What the policy insures." }, []);
    var cb = panel.querySelector(".panel-body");
    cb.appendChild(ui.kv({ k: "Product", v: policy.product }));
    cb.appendChild(ui.kv({ k: "Sum insured", v: policy.sumInsured || "—", what: "The aggregate limit for the term." }));
    var bucket = (PAS.pasRecordTables(policy).find(function (t) { return t.name === "policy_limit_bucket"; }) || { rows: [] }).rows.slice(-1)[0];
    if (bucket && bucket[6] !== "—") cb.appendChild(ui.kv({ k: "Limit available this term", v: bucket[6], what: "Sum insured less claim payments on losses in the live term.", why: "Aggregate limits erode as claims are paid." }));
    cb.appendChild(ui.kv({ k: "Premium", v: PAS.money(policy.premium), what: "Annual premium. Fees and taxes are shown separately." }));
    cb.appendChild(ui.kv({ k: "Term number", v: policy.termNumber, what: "How many times this policy has renewed." }));
    cb.appendChild(ui.kv({ k: "State", v: policy.state || "—", what: "Jurisdiction this risk is written in." }));
    cb.appendChild(ui.kv({ k: "Submitted", v: (policy.submittedOn || policy.effectiveDate) ? PAS.fmtDate(policy.submittedOn || policy.effectiveDate) : "—", what: "When this record first entered the book.", why: policy.submittedOn ? "" : "Not separately recorded for this record — falls back to its effective date." }));
    /* Everything below is the source rating-engine quote's own reported metadata — read straight
       off policy.quote.issuedQuoteMeta (never copied onto the policy record itself, so it always
       reflects exactly what was imported). Its bind/policy status text describes the UPSTREAM
       system's state at export time, which is deliberately NOT the same thing as this record's own
       `status` field above (PAS activates an imported quote immediately on import) — labelled as
       such so the two are never mistaken for one another. */
    var iqm = policy.quote && policy.quote.issuedQuoteMeta;
    if (iqm) {
      var qmWrap = ui.h("div", { class: "mt-13" });
      qmWrap.appendChild(ui.tipLabel({ text: "Source quote details", what: "Metadata reported by the rating engine that produced this quote — not fields on the policy record itself.", className: "label-11 block mb-9" }));
      if (iqm.quoteNumber) qmWrap.appendChild(ui.kv({ k: "Quote number", v: iqm.quoteNumber, mono: true }));
      if (iqm.quoteDate) qmWrap.appendChild(ui.kv({ k: "Quote date", v: PAS.fmtDate(iqm.quoteDate) }));
      if (iqm.bindDate) qmWrap.appendChild(ui.kv({ k: "Bind date", v: PAS.fmtDate(iqm.bindDate) }));
      if (iqm.bindStatus) qmWrap.appendChild(ui.kv({ k: "Bind status (source system)", v: iqm.bindStatus, why: "As reported by the rating engine at export time — separate from this record's own Status above, which PAS sets on import." }));
      if (iqm.policyStatus) qmWrap.appendChild(ui.kv({ k: "Policy status (source system)", v: iqm.policyStatus, why: "As reported by the rating engine at export time — separate from this record's own Status above, which PAS sets on import." }));
      if (iqm.product) qmWrap.appendChild(ui.kv({ k: "Program", v: iqm.product, what: "The rating engine's own product/program name — may be more specific than the LOB above." }));
      /* issuedQuoteMeta isn't a fixed schema — a rating engine can (and does) add fields this page
         has never seen before (e.g. fleetSizeMinimum, radiusOfOperation — the underwriting.refers
         reasons' own trigger values). Rather than hand-coding every field name as it shows up and
         silently dropping whatever hasn't been coded yet, anything not already rendered above (or
         handled elsewhere — parties/drivers/issuedBy) is shown automatically below. */
      var IQM_HANDLED_KEYS = { quoteNumber: 1, quoteDate: 1, bindDate: 1, bindStatus: 1, policyStatus: 1, product: 1, parties: 1, drivers: 1, issuedBy: 1 };
      var extraKeys = Object.keys(iqm).filter(function (k) { return !IQM_HANDLED_KEYS[k] && iqm[k] != null && iqm[k] !== ""; });
      if (extraKeys.length) {
        extraKeys.forEach(function (k) {
          var label = k.replace(/([A-Z])/g, " $1").toLowerCase().replace(/^./, function (c) { return c.toUpperCase(); }).trim();
          var val = iqm[k];
          var display = Array.isArray(val)
            ? val.map(function (v) { return typeof v === "object" && v ? JSON.stringify(v) : String(v); }).join(", ")
            : (typeof val === "object" ? JSON.stringify(val) : String(val));
          qmWrap.appendChild(ui.kv({ k: label, v: display, why: "Reported by the rating engine — not a field this page specifically knows about, shown automatically." }));
        });
      }
      cb.appendChild(qmWrap);
    }
    var charges = (PAS.pasRecordTables(policy).find(function (t) { return t.name === "policy_charge"; }) || { rows: [] }).rows;
    if (charges.length) {
      var chWrap = ui.h("div", { class: "mt-13" });
      chWrap.appendChild(ui.tipLabel({ text: "Fees and taxes", what: "Charges on top of premium, each payable to its own party.", why: "Kept apart from premium because each is paid on to a different party.", className: "label-11 block mb-9" }));
      charges.forEach(function (r) { chWrap.appendChild(ui.kv({ k: r[3], v: r[6] + " → " + r[5], what: PAS.displayValue(r[2]) + (r[7] === "Yes" ? "; refundable pro rata on cancellation" : "; not refundable") + "." })); });
      cb.appendChild(chWrap);
    }
    var breakdown = PAS.coverageBreakdown(policy);
    if (breakdown.length) {
      var covWrap = ui.h("div", { class: "mt-13" });
      covWrap.appendChild(ui.tipLabel({ text: "Coverage breakdown", what: "Premium split across this product's layers of cover.", why: "A fixed percentage split (PAS.COVERAGE_TEMPLATE) applied to this policy's own premium — a documented modeling simplification, not a live-rated figure per layer.", className: "label-11 block mb-9" }));
      var maxShare = Math.max.apply(null, breakdown.map(function (c) { return c.premium; }));
      breakdown.forEach(function (c) {
        covWrap.appendChild(ui.hbar({ label: c.name, value: c.premium, max: maxShare, note: PAS.money(c.premium) + " · " + Math.round(c.share * 100) + "%", tone: c.premium === maxShare ? "indigo" : "blue" }));
      });
      cb.appendChild(covWrap);
    }
    return section("cover", "Cover", null, panel);
  }

  /* ================= parties ================= */
  function partiesSection(policy) {
    var panel = ui.panel({ title: "Parties & distribution", what: "Who is insured and who placed the business." }, []);
    var pb = panel.querySelector(".panel-body");
    /* Each party carries its ERD party_id (one per real name across the book) and its
       policy_party role_type, linking to the policy_party rows on the PAS records tab. */
    function partyVal(name, role) {
      if (!name || name === "Direct") return name || "—";
      return ui.h("span", { style: { display: "inline-flex", gap: "7px", alignItems: "center", flexWrap: "wrap" } }, [
        document.createTextNode(name),
        ui.erdRef(PAS.partyIdOf(name), PAS.recordsHref(policy.id, "policy_party"), "Party ID · " + PAS.displayValue(role)),
      ]);
    }
    pb.appendChild(ui.kv({ k: "Named insured", v: partyVal(policy.holder, "named_insured"), what: "The party the policy is issued to." }));
    (policy.parties && policy.parties.additionalInsureds || []).forEach(function (n, i) {
      pb.appendChild(ui.kv({ k: "Additional insured " + (i + 1), v: partyVal(n, "additional_insured") }));
    });
    (policy.parties && policy.parties.certificateHolders || []).forEach(function (n, i) {
      pb.appendChild(ui.kv({ k: "Certificate holder " + (i + 1), v: n }));
    });
    pb.appendChild(ui.kv({ k: "Producer", v: partyVal(policy.producer, "producer"), what: "Broker or channel that placed the risk — the initiator, not the decision-maker." }));
    /* Underwritten by: who accepted the risk — PAS.underwriterOf, the one shared source every
       screen that names this reads from (also the renewal pipeline's owner column, requestedByCell
       on Pending Approvals). Normally a real completed Underwriting decision; for a quote-imported
       policy (no separate underwriting step at all) it's the source quote's own issuedBy. */
    var uwDecision = policy.history.filter(function (h) { return h.type === "Underwriting" && h.status === "Completed"; }).sort(function (a, b) { return b.seq - a.seq; })[0];
    var uwName = PAS.underwriterOf(policy);
    pb.appendChild(ui.kv({
      k: "Underwritten by", v: uwName || "—",
      what: uwDecision ? "Who actually approved or declined this risk — read from that decision's own audit trail, not the initiator."
        : uwName ? "No separate underwriting decision on this record — it was issued directly from an imported quote, so this is who/what issued it, per the source rating engine."
        : "No completed underwriting decision on file yet.",
      why: "Producer is who asked; this is who accepted the risk and is accountable for it.",
    }));
    pb.appendChild(ui.kv({ k: "MGA", v: partyVal(policy.mga, "mga"), what: "Wholesale facility holding binding authority on this risk." }));
    pb.appendChild(ui.kv({ k: "Carrier", v: partyVal(policy.carrier, "carrier"), what: "Risk-bearing partner this policy is actually written on." }));
    pb.appendChild(ui.kv({ k: "ETag", v: policy.etag || PAS.getPolicyEtag(policy.id), mono: true, what: "Concurrency token for PAS API writes." }));
    pb.appendChild(ui.kv({ k: "Auto-renew", v: policy.autoRenew ? "Yes" : "No" }));
    pb.appendChild(ui.kv({ k: "Status", v: ui.badge(policy.status) }));
    if (policy.binder) {
      pb.appendChild(ui.tipLabel({ text: "Binder", what: "Provisional cover note — legal evidence of cover until formal issue.", why: "Each subjectivity below is a condition on the quote that must be met or waived before issue.", className: "label-11 block mt-13 mb-9" }));
      var br = PAS.bindRequestOf(policy);
      if (br) pb.appendChild(ui.kv({ k: "Bind request", v: ui.h("span", { style: { display: "inline-flex", gap: "7px", alignItems: "center" } }, [ui.erdRef(br.bindRequestId, PAS.recordsHref(policy.id, "bind_request"), "Bind request"), ui.pill(br.authorityCheckResult === "referred" ? "amber" : "green", br.authorityCheckResult === "referred" ? "Referred" : "Within authority")]), what: "Whether the bind was inside the underwriter's authority or referred." }));
      pb.appendChild(ui.kv({ k: "Binder number", v: policy.binder.number, mono: true }));
      pb.appendChild(ui.kv({ k: "Bound on", v: policy.binder.boundOn ? PAS.fmtDate(policy.binder.boundOn) : "—" }));
      pb.appendChild(ui.kv({ k: "Expiry", v: policy.binder.expiryDate || "—", rule: "Issuing after binder expiry is not permitted — the risk must be re-bound." }));
      (policy.binder.subjectivities || []).forEach(function (s) {
        var state = s.met ? ["green", "Met"] : s.waived ? ["gray", "Waived"] : s.stage === "post_bind" ? ["blue", "Post-bind — carried to policy at issue"] : ["amber", "Outstanding — blocks issue"];
        pb.appendChild(ui.kv({ k: s.label, v: ui.pill(state[0], state[1]), why: s.waived ? ("Waived by " + s.waivedBy + ": " + s.waiverReason) : "" }));
      });
    }
    if (policy.packageLines) {
      pb.appendChild(ui.tipLabel({ text: "Package lines", className: "label-11 block mt-13 mb-9" }));
      policy.packageLines.forEach(function (ln) {
        pb.appendChild(ui.kv({ k: ln.line, v: Math.round(ln.premiumShare * 100) + "% of premium" }));
      });
    }
    var dupes = PAS.findDuplicatePolicies(policy.holder, policy.product);
    if (dupes.length > 1) pb.appendChild(ui.callout("warn", "Possible duplicate: " + dupes.length + " active policies for same insured and product."));
    return section("parties", "Parties", null, panel);
  }

  /* ================= vehicles & drivers ================= */
  function vehicleCard(v) {
    var card = ui.h("div", { class: "veh-card" }, [
      ui.h("div", { class: "veh-unit" }, v.unit),
      ui.h("div", { class: "veh-meta" }, v.type + " · " + v.make + " " + v.model + " · " + v.year),
      ui.h("div", { class: "veh-vin" }, v.vin),
    ]);
    if (v.drivers.length) {
      card.appendChild(ui.h("div", { class: "veh-drivers-label" }, "Drivers (" + v.drivers.length + ")"));
      var row = ui.h("div", { class: "driver-chip-row" });
      v.drivers.forEach(function (d, i) {
        var initials = d.name.trim().split(/\s+/).map(function (p) { return p[0]; }).slice(0, 2).join("").toUpperCase();
        row.appendChild(ui.h("span", { class: "driver-chip" + (i === 0 ? " lead" : "") }, [
          ui.h("span", { class: "driver-avatar" }, initials),
          document.createTextNode(d.name + " "),
          ui.h("span", { class: "role" }, "· " + d.contextRole),
        ]));
      });
      card.appendChild(row);
    } else {
      card.appendChild(ui.h("div", { class: "faint-note", style: { marginTop: "11px" } }, "No named driver — trailer, towed by an assigned truck."));
    }
    return card;
  }
  function vehiclesSection(fleet) {
    var grid = ui.h("div", { class: "veh-grid" }, fleet.vehicles.map(vehicleCard));
    var sub = fleet.vehicles.length > 1 ? "Every unit on this policy, with the driver(s) assigned to it" : "This vehicle, with every driver who operates it";
    return section("vehicles", fleet.isFleet ? "Vehicles & drivers" : "Vehicle & drivers", sub, grid);
  }

  /* Real driver data straight from the imported quote — its own shape (age, DOB, DL number,
     verification status), never forced into the synthetic fleet's make/model/VIN card layout,
     which has nothing real to show for these fields anyway. */
  function driversSection(drivers) {
    var table = ui.dataTable({
      columns: ["Name", "Age", "Sex", "DOB", "License #", "License state", "License class", "Experience", "Status"],
      rows: drivers.map(function (d) {
        return [
          d.name || "—", d.age != null ? String(d.age) : "—", d.sex || "—",
          d.dob || "—", d.dlNumber || "—", d.licenseState || "—", d.licenseClass || "—",
          d.experience || "—",
          d.status ? ui.pill(/pending/i.test(d.status) ? "amber" : /verified|confirmed/i.test(d.status) ? "green" : "gray", d.status) : "—",
        ];
      }),
      emptyText: "No drivers on the imported quote.",
    });
    return section("drivers", "Drivers", "As reported on the imported rating-engine quote, not the synthetic fleet model", table);
  }

  /* ================= claims & risk ================= */
  function claimActionForm(policy, open, rerender) {
    var wrap = ui.h("div", { class: "mt-18" });
    wrap.appendChild(ui.tipLabel({ text: "Update a claim", what: "Change an open claim's reserve, pay against it, or close it.", why: "A payment cannot exceed the open reserve — raise the reserve first, as an adjuster would.", className: "label-11 block mb-9" }));
    var claimSel = ui.h("select", { class: "field-input select-fixed" });
    open.forEach(function (c) { claimSel.appendChild(ui.h("option", { value: c.id }, c.id + " — " + c.type + " (reserve " + PAS.money(c.reserved) + ")")); });
    var actionSel = ui.h("select", { class: "field-input select-fixed" });
    [["reserve", "Set reserve to"], ["payment", "Record payment"], ["close", "Close claim"]].forEach(function (a) {
      actionSel.appendChild(ui.h("option", { value: a[0] }, a[1]));
    });
    var amountInput = ui.h("input", { class: "field-input", type: "number", min: "0", step: "1", placeholder: "Amount" });
    var payeeInput = ui.h("input", { class: "field-input", placeholder: "Payee (for payments)" });
    var reasonInput = ui.h("input", { class: "field-input", placeholder: "Reason (required)" });
    var msg = ui.h("div", { class: "field-hint" });
    var btn = ui.h("button", { class: "btn tone-primary", type: "button" }, "Apply");
    btn.addEventListener("click", function () {
      var action = actionSel.value, id = claimSel.value, reason = reasonInput.value;
      var res = action === "reserve" ? PAS.setClaimReserve(policy.id, id, amountInput.value, reason)
        : action === "payment" ? PAS.recordClaimPayment(policy.id, id, amountInput.value, payeeInput.value, reason)
        : PAS.closeClaim(policy.id, id, reason);
      if (!res.ok) { msg.textContent = res.error; return; }
      rerender();
    });
    var row = ui.h("div", { style: { display: "flex", flexWrap: "wrap", gap: "9px", alignItems: "flex-end" } });
    row.appendChild(ui.field({ label: "Claim" }, claimSel));
    row.appendChild(ui.field({ label: "Action" }, actionSel));
    row.appendChild(ui.field({ label: "Amount" }, amountInput));
    row.appendChild(ui.field({ label: "Payee" }, payeeInput));
    row.appendChild(ui.field({ label: "Reason" }, reasonInput));
    row.appendChild(btn);
    wrap.appendChild(row);
    wrap.appendChild(msg);
    return wrap;
  }

  /* Claims follow Module 11 of the Veridex ERD: each claim's paid and reserved figures are the
     result of a movement ledger (reserve changes and payments), never a number typed over the old
     one. The Term column is the policy term in force on the loss date — the term whose cover the
     claim is checked against. */
  function claimsSection(policy, rerender) {
    var claims = policy.claims || [];
    var body = [];
    body.push(ui.tipLabel({ text: "Claims", what: "Every claim reported against this policy.", why: "Incurred is always paid plus the open reserve; both come from the movement ledger below.", className: "label-11 block mb-9" }));
    body.push(ui.dataTable({
      columns: ["Claim", "Type", "Status", { label: "Loss date", what: "Seed claims only record a report date, so it is used as the loss date." }, { label: "Term", what: "The policy term in force on the loss date." }, { label: "Version in force", what: "The policy version in force on the loss date — the cover this claim is checked against.", why: "Checked against the version in force on the loss date, so a later backdated change is taken into account." }, "Incurred", "Paid", "Reserved"],
      rows: claims.map(function (c) {
        var v = c.lossDate ? PAS.versionAt(policy, c.lossDate) : null;
        return [ui.h("span", { class: "cell-id" }, c.id), c.type, ui.pill(c.status === "Open" ? "amber" : "gray", c.status), PAS.fmtDate(c.lossDate), c.termNumber ? "Term " + c.termNumber : "Outside recorded terms",
          v ? ui.erdRef(v.policyVersionId, PAS.recordsHref(policy.id, "policy_version"), "Cover: " + PAS.statusLabel(v.snapshot.status) + ", premium " + (v.snapshot.premium == null ? "not recorded" : PAS.money(v.snapshot.premium))) : "No version in force",
          PAS.money(c.incurred), PAS.money(c.paid), PAS.money(c.reserved)];
      }),
      emptyText: "No claims on file for this policy.",
    }));

    if (claims.length) {
      var moves = [];
      claims.forEach(function (c) {
        (c.movements || []).forEach(function (m) { moves.push({ c: c, m: m }); });
      });
      body.push(ui.tipLabel({ text: "Reserve and payment ledger (" + moves.length + ")", what: "Every reserve change and payment, in the order they happened.", why: "Rows are only ever added. Rows marked as seed data were rebuilt from the claim's totals because the original history was not recorded.", className: "label-11 block mt-18 mb-9" }));
      function movementLabel(m) { return m.kind === "payment" ? "Payment to " + m.payee : (m.change >= 0 ? "Reserve raised" : "Reserve reduced"); }
      var ledger = ui.sortableTable({
        storageKey: "pas.claimLedger.columns.v1",
        pageSize: 10,
        rows: moves,
        columns: [
          { key: "claim", label: "Claim", locked: true, sortValue: function (x) { return x.c.id; }, cell: function (x) { return ui.h("span", { class: "cell-id" }, x.c.id); } },
          { key: "date", label: "Date", locked: true, sortValue: function (x) { return x.m.date || ""; }, cell: function (x) { return PAS.fmtDate(x.m.date); } },
          { key: "movement", label: "Movement", locked: true, sortValue: function (x) { return movementLabel(x.m); }, cell: function (x) { return movementLabel(x.m); } },
          { key: "amount", label: "Amount", locked: true, sortValue: function (x) { return x.m.kind === "payment" ? x.m.amount : x.m.change; }, cell: function (x) { return PAS.money(x.m.kind === "payment" ? x.m.amount : x.m.change); } },
          { key: "balance", label: "Reserve after", locked: true, sortValue: function (x) { return x.m.kind === "payment" ? -1 : x.m.balanceAfter; }, cell: function (x) { return x.m.kind === "payment" ? "—" : PAS.money(x.m.balanceAfter); } },
          { key: "reason", label: "Reason", locked: true, sortValue: function (x) { return x.m.reason || ""; }, cell: function (x) { return x.m.reason; } },
          { key: "by", label: "By", locked: true, sortValue: function (x) { return x.m.user || ""; }, cell: function (x) { return x.m.seeded ? ui.pill("gray", "Seed data") : x.m.user; } },
        ],
      });
      body.push(ledger.tableWrap);

      var open = claims.filter(function (c) { return c.status === "Open"; });
      if (open.length) body.push(claimActionForm(policy, open, rerender));
    }

    var risk = policy.risk || {};
    var riskKeys = Object.keys(RISK_LABELS).filter(function (k) { return risk[k] !== undefined && risk[k] !== false; });
    if (riskKeys.length) {
      var riskPanel = ui.h("div", { class: "mt-18" });
      riskPanel.appendChild(ui.tipLabel({ text: "Underwriting factors", what: "The risk inputs behind this policy's underwriting decision.", className: "label-11 block mb-9" }));
      riskKeys.forEach(function (k) {
        riskPanel.appendChild(ui.kv({ k: RISK_LABELS[k], v: typeof risk[k] === "boolean" ? "Yes" : String(risk[k]) }));
      });
      if (risk.infoPendingNote) riskPanel.appendChild(ui.kv({ k: "Note", v: risk.infoPendingNote }));
      body.push(riskPanel);
    }

    var policyAudit = PAS.getGlobalAuditLog().filter(function (a) { return a.policyId === policy.id; });
    body.push(ui.tipLabel({ text: "Admin audit trail (" + policyAudit.length + ")", what: "Every PAS-admin-level write against this specific record.", why: "Separate from the transaction ledger below — this is the security/compliance log, not the business history.", className: "label-11 block mt-18 mb-9" }));
    body.push(ui.dataTable({
      columns: ["When", "User", "Action", "Detail"],
      rows: policyAudit.map(function (a) { return [(a.at || "").slice(0, 19), a.user, a.action, a.detail || "—"]; }),
      emptyText: "No admin-level writes recorded against this record yet.",
    }));
    return section("claims", "Claims & risk", null, body);
  }

  /* ================= activity & decisions ================= */
  function activityField(k, v, kTitle) {
    return ui.h("div", {}, [ui.h("div", { class: "af-k", title: kTitle || null }, k), ui.h("div", { class: "af-v" }, v)]);
  }
  function activityCard(h) {
    var meta = h.meta || {};
    var fields = [];
    if (h.type === "Issuance") {
      fields = [activityField("Bound by", h.approvedBy || h.user || "System")];
    } else if (h.type === "Underwriting") {
      var outcome = (h.title || "").replace(/^Underwriting:\s*/, "") || "—";
      fields = [
        activityField("Outcome", outcome),
        activityField("Risk score", meta.score != null ? String(meta.score) : "—"),
        activityField("Authority tier", meta.tier || "—"),
        activityField("Decided by", h.user || "—"),
      ];
    } else if (h.type === "Endorsement") {
      var impact = meta.premiumImpact || 0;
      fields = [
        activityField("Change type", meta.changeType || "—"),
        activityField("Materiality", meta.materiality || "—"),
        activityField("Premium impact", impact ? (impact >= 0 ? "+" : "") + money(impact) : "No premium impact"),
        activityField("Initiated by", meta.initiatedBy || "—"),
      ];
    } else if (h.type === "Renewal") {
      if (meta.renewalNotice) {
        var r = meta.recipients || {};
        fields = [activityField("Notified", [r.customer, r.underwriter, r.lead].filter(Boolean).join(", ") || "—")];
      } else if (meta.previousPremium != null) {
        var delta = meta.newPremium - meta.previousPremium;
        fields = [
          activityField("Premium before", money(meta.previousPremium)),
          activityField("Premium after", money(meta.newPremium)),
          activityField("Change", (delta >= 0 ? "+" : "") + money(delta) + (meta.previousPremium ? " (" + pct(delta / meta.previousPremium) + ")" : "")),
        ];
      }
    } else if (h.type === "Cancellation") {
      fields = [
        activityField("Reason", meta.reason || "—"),
        activityField("Initiated by", meta.initiatedBy || "—"),
        activityField("Type", meta.cancelType || "—"),
        activityField("Refund", meta.refund != null ? money(meta.refund) : "—"),
      ];
    } else if (h.type === "Reinstatement") {
      fields = [
        activityField("Days since cancellation", meta.gapDays != null ? meta.gapDays + "d" : "—"),
        activityField("Outstanding collected", meta.outstanding != null ? money(meta.outstanding) : "—"),
        activityField("Decided by", h.user || "—"),
      ];
    } else if (h.type === "Transfer") {
      fields = [activityField("Previous holder", meta.previousHolder || "—"), activityField("New holder", meta.newHolder || "—")];
    } else if (h.type === "Servicing") {
      fields = [activityField("Category", meta.category || "—"), activityField("Channel", meta.channel || "—"), activityField("SLA", meta.sla || "—", "SLA = Service Level Agreement: the turnaround commitment for this category.")];
    }

    var card = ui.h("div", { class: "activity-card", dataset: { kind: h.type } }, [
      ui.h("div", { class: "activity-head" }, [
        ui.h("span", { class: "activity-kind" }, ACTIVITY_LABEL[h.type] || h.type),
        ui.h("span", { class: "activity-date" }, h.date),
      ]),
    ]);
    if (fields.length) card.appendChild(ui.h("div", { class: "activity-fields" }, fields));
    card.appendChild(ui.h("div", { class: "activity-detail" }, h.detail));
    return card;
  }
  function activitySection(policy) {
    var sorted = policy.history.slice().sort(function (a, b) { return b.seq - a.seq; });
    var list = ui.h("div", { class: "activity-list" }, sorted.map(activityCard));
    return section("activity", "Activity & decisions", "Every issuance, underwriting call, endorsement, renewal, cancellation and reinstatement on this policy", list);
  }

  /* ================= documents ================= */
  function documentsSection(policy, rerender) {
    var headRow = ui.h("div", { style: { display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "11px" } });
    headRow.appendChild(ui.tipLabel({ text: "Generated documents", what: "Versioned PDFs produced by the platform and stored against the policy.", why: "Every issue, endorsement and cancellation regenerates the pack so the customer's copy matches the system of record." }));
    var genBtn = ui.h("button", { class: "btn tone-primary" }, [PAS.icon("plus", { size: 13 }), document.createTextNode(" Generate schedule")]);
    genBtn.addEventListener("click", function () {
      PAS.api.call("POST", "/api/v1/policies/" + policy.id + "/documents", { template: "policySchedule" },
        { module: "Issuance", policyId: policy.id, statusCode: 201, label: "Generate schedule — " + policy.holder, response: { documentId: PAS.uid("DOC"), name: "Policy schedule", version: ((policy.documents && policy.documents.length) || 0) + 1, events: ["documentGenerated"] } })
        .then(function () { PAS.generateDoc(policy.id, "Policy schedule", "Schedule"); rerender(); });
    });
    headRow.appendChild(genBtn);
    if (policy.quote) {
      var invBtn = ui.h("button", { class: "btn" }, [PAS.icon("file-text", { size: 13 }), document.createTextNode(" Generate invoice")]);
      invBtn.addEventListener("click", function () {
        PAS.api.call("POST", "/api/v1/policies/" + policy.id + "/documents", { template: "invoice" },
          { module: "Servicing", policyId: policy.id, statusCode: 201, label: "Generate invoice — " + policy.holder, response: { documentId: PAS.uid("DOC"), name: "Invoice", events: ["documentGenerated"] } })
          .then(function () {
            var updated = PAS.generateInvoice(policy.id);
            var newDoc = updated.documents.filter(function (d) { return d.type === "Invoice"; }).pop();
            location.href = "invoice.html?policy=" + encodeURIComponent(policy.id) + "&doc=" + encodeURIComponent(newDoc.id);
          });
      });
      headRow.appendChild(invBtn);
    }
    var table = ui.dataTable({
      columns: ["Document", { label: "Type", what: "Schedule, certificate, invoice, notice or evidence." }, { label: "Version", what: "Incremented each regeneration.", why: "Lets you prove what the customer held on any date." }, "Generated", { label: "Delivery", what: "PAS document delivery status — or, for evidence received from the insured/broker, when it arrived." }, { label: "Txn", what: "Ledger row that triggered generation, or that this evidence supports." }, { label: "Policy version", what: "The policy version current when this document was produced." }, ""],
      rows: (policy.documents || []).map(function (d) {
        var docVersion = PAS.versionAt(policy, String(d.generatedAt || PAS.todayISO()).slice(0, 10));
        var nameSpan = ui.h("span", { style: { display: "inline-flex", alignItems: "center", gap: "7px", fontWeight: "600" } }, [PAS.icon("file-text", { size: 13, color: "var(--color-link)" }), document.createTextNode(d.name)]);
        var actions = ui.h("span", { style: { display: "inline-flex", gap: "6px" } });
        if (d.type === "Invoice") {
          var viewBtn = ui.h("button", { class: "btn small" }, "View");
          viewBtn.addEventListener("click", function (e) { e.stopPropagation(); location.href = "invoice.html?policy=" + encodeURIComponent(policy.id) + "&doc=" + encodeURIComponent(d.id); });
          actions.appendChild(viewBtn);
          var downloadBtn = ui.h("button", { class: "btn small" }, [PAS.icon("download", { size: 12 }), document.createTextNode(" Download")]);
          downloadBtn.addEventListener("click", function (e) {
            e.stopPropagation();
            var payload = PAS.invoiceFor(policy, d);
            PAS.api.call("GET", "/api/v1/policies/" + policy.id + "/invoices/" + d.id, {},
              { module: "Servicing", policyId: policy.id, statusCode: 200, label: "Download invoice — " + policy.holder, response: payload })
              .then(function () { PAS.downloadJson((payload.invoiceNumber || d.name) + ".json", payload); });
          });
          actions.appendChild(downloadBtn);
        } else if (d.type === "Policy Document" && d.payload) {
          /* Policy documents leave PAS as a PDF (browser print-to-PDF on the formatted view),
             matching how a customer actually receives one — unlike the invoice, which stays JSON
             for the Billing module to consume programmatically. */
          var viewDocBtn = ui.h("button", { class: "btn small" }, "View");
          viewDocBtn.addEventListener("click", function (e) { e.stopPropagation(); location.href = "policy-document.html?policy=" + encodeURIComponent(policy.id) + "&doc=" + encodeURIComponent(d.id); });
          actions.appendChild(viewDocBtn);
        }
        /* "Received" means this arrived FROM the insured/broker as evidence for a request (a
           driver's license, a signed renewal declaration, proof of payment) — there is nothing
           for PAS to deliver onward, so the outbound "Mark delivered"/"Mark sent" action doesn't
           apply to it, unlike every other document type here which PAS itself generates and sends. */
        if (d.deliveryStatus !== "Received") {
          var delBtn = ui.h("button", { class: "btn small" }, d.type === "Invoice" ? "Mark sent" : "Mark delivered");
          delBtn.addEventListener("click", function (e) { e.stopPropagation(); PAS.markDocumentDelivered(policy.id, d.id); rerender(); });
          actions.appendChild(delBtn);
        }
        var deliveryTone = (d.deliveryStatus === "Delivered" || d.deliveryStatus === "Received") ? "green" : "amber";
        return [nameSpan, d.type, ui.pill("gray", "v" + d.version), PAS.fmtDate(d.generatedAt), ui.pill(deliveryTone, d.deliveryStatus || "Generated"), d.transactionId ? d.transactionId.slice(0, 12) : "—",
          docVersion ? ui.erdRef(docVersion.policyVersionId, PAS.recordsHref(policy.id, "policy_form")) : "—", actions];
      }),
      emptyText: "No documents yet. Issuing the policy generates the schedule and certificate.",
    });
    return section("documents", "Documents", "Every generated version, not just the latest", [headRow, table]);
  }

  /* ================= transaction ledger ================= */
  function ledgerSection(policy) {
    var sorted = policy.history.slice().sort(function (a, b) { return b.seq - a.seq; });
    var table = ui.dataTable({
      columns: [{ label: "Seq", what: "Order within this policy's ledger." }, "Date", "Type", { label: "Recorded as", what: "How this row is recorded on the policy.", why: "A transfer is recorded as an endorsement, a reissue as a correction, a reversal as a reversal. Underwriting, bind and submission rows are not policy transactions." }, { label: "Term", what: "The term the row was written in." }, { label: "Version", what: "The policy version this transaction opened, if it changed the policy." }, { label: "Status", what: "Whether this transaction has been applied." }, "Detail", "By"],
      rows: sorted.map(function (h) {
        var recordedAs = PAS.recordedAsLabel(policy, h);
        var erdCell = recordedAs ? ui.erdRef(recordedAs, PAS.recordsHref(policy.id, "policy_transaction"), "Reason: " + PAS.displayValue(PAS.erdReasonCodeOf(h))) : "—";
        var termNo = h.termNumber || ((PAS.termOnDate(policy, h.date) || {}).termNumber) || policy.termNumber;
        var ver = PAS.versionOfTxn(policy, h.id);
        var detail = ui.h("span", { style: { fontSize: "12px", color: "var(--color-ink-secondary)", whiteSpace: "normal", display: "inline-block", maxWidth: "420px" } }, h.detail);
        if (h.reversesTransactionId) {
          var orig = policy.history.find(function (o) { return o.id === h.reversesTransactionId; });
          if (orig) detail.appendChild(document.createTextNode(" Reverses #" + orig.seq + "."));
        }
        if (h.meta && h.meta.outOfSequence) detail.appendChild(document.createTextNode(" Out of sequence."));
        return [ui.h("span", { style: { fontFamily: "var(--mono)", fontSize: "11.5px", color: "var(--color-muted)" } }, "#" + h.seq), h.date, ui.modulePill(h.type), erdCell,
          ui.erdRef(PAS.termIdOf(policy.id, termNo), PAS.recordsHref(policy.id, "policy_term")),
          ver ? ui.erdRef(ver.policyVersionId + (ver.supersededAt ? " (superseded)" : ""), PAS.recordsHref(policy.id, "policy_version")) : "—",
          ui.txnStatusBadge(h.status, h.type, h.meta), detail, (h.approvedBy || h.user)];
      }),
    });
    return section("ledger", "Transaction ledger", "The raw append-only log the Activity & decisions tab is built from", table);
  }

  /* ================= PAS records (Veridex v4.9 ERD) =================
     Every PAS table in the ERD (Modules 9, 10 and 27) for this policy, from PAS.pasRecordTables.
     Recorded tables are written when a change is saved; derived tables are built from data the
     record already holds. Also: the two-date version lookup the ERD's policy_version supports,
     and the post-bind conditions form. */
  function versionLookup(policy) {
    var wrap = ui.h("div", { class: "mb-10" });
    wrap.appendChild(ui.tipLabel({ text: "What was in force?", what: "Finds the policy version covering a date.", why: "Leave 'As known on' empty for the record as it stands now. Set it to an earlier date to see what the system said then, before any later backdated change.", className: "label-11 block mb-9" }));
    var onInput = ui.h("input", { class: "field-input", type: "date", value: PAS.todayISO() });
    var knownInput = ui.h("input", { class: "field-input", type: "date" });
    var out = ui.h("div", { class: "mt-13" });
    var btn = ui.h("button", { class: "btn tone-primary", type: "button" }, "Look up");
    function show() {
      out.innerHTML = "";
      if (!onInput.value) { out.appendChild(ui.h("div", { class: "field-hint" }, "Choose a cover date.")); return; }
      var v = PAS.versionAt(policy, onInput.value, knownInput.value || null);
      if (!v) {
        out.appendChild(ui.callout("warn", "No policy version covers " + PAS.fmtDate(onInput.value) + (knownInput.value ? " as known on " + PAS.fmtDate(knownInput.value) : "") + "."));
        return;
      }
      var box = ui.h("div", {});
      box.appendChild(ui.kv({ k: "Version", v: v.policyVersionId, mono: true }));
      box.appendChild(ui.kv({ k: "Applies", v: PAS.fmtDate(v.effectiveFrom) + " → " + PAS.fmtDate(v.effectiveTo) }));
      box.appendChild(ui.kv({ k: "Recorded", v: String(v.recordedAt).slice(0, 19).replace("T", " ") + (v.supersededAt ? " (later superseded " + String(v.supersededAt).slice(0, 19).replace("T", " ") + ")" : "") }));
      box.appendChild(ui.kv({ k: "Named insured", v: v.snapshot.holder }));
      box.appendChild(ui.kv({ k: "Premium", v: v.snapshot.premium == null ? "Not recorded" : PAS.money(v.snapshot.premium) }));
      box.appendChild(ui.kv({ k: "Status", v: PAS.statusLabel(v.snapshot.status) }));
      out.appendChild(box);
    }
    btn.addEventListener("click", show);
    var row = ui.h("div", { style: { display: "flex", flexWrap: "wrap", gap: "9px", alignItems: "flex-end" } });
    row.appendChild(ui.field({ label: "Cover on" }, onInput));
    row.appendChild(ui.field({ label: "As known on (optional)" }, knownInput));
    row.appendChild(btn);
    wrap.appendChild(row);
    wrap.appendChild(out);
    return wrap;
  }

  function conditionForms(policy, rerender) {
    var wrap = ui.h("div", { class: "mt-13" });
    var msg = ui.h("div", { class: "field-hint" });
    function result(res) { if (!res.ok) { msg.textContent = res.error; return; } rerender(); }

    var typeSel = ui.h("select", { class: "field-input select-fixed" });
    PAS.CONDITION_TYPES.forEach(function (t) { typeSel.appendChild(ui.h("option", { value: t }, PAS.displayValue(t))); });
    var consSel = ui.h("select", { class: "field-input select-fixed" });
    PAS.CONDITION_CONSEQUENCES.forEach(function (t) { consSel.appendChild(ui.h("option", { value: t }, PAS.displayValue(t))); });
    var textInput = ui.h("input", { class: "field-input", placeholder: "Condition (required)" });
    var dueInput = ui.h("input", { class: "field-input", type: "date", value: PAS.addDays(PAS.todayISO(), 30) });
    var addBtn = ui.h("button", { class: "btn tone-primary", type: "button" }, "Add condition");
    addBtn.addEventListener("click", function () {
      result(PAS.addPolicyCondition(policy.id, { conditionType: typeSel.value, text: textInput.value, dueDate: dueInput.value, consequence: consSel.value }));
    });
    var addRow = ui.h("div", { style: { display: "flex", flexWrap: "wrap", gap: "9px", alignItems: "flex-end" } });
    addRow.appendChild(ui.field({ label: "Type" }, typeSel));
    addRow.appendChild(ui.field({ label: "Condition" }, textInput));
    addRow.appendChild(ui.field({ label: "Due" }, dueInput));
    addRow.appendChild(ui.field({ label: "If not met" }, consSel));
    addRow.appendChild(addBtn);
    wrap.appendChild(addRow);

    var open = (policy.conditions || []).filter(function (c) { return c.status === "open"; });
    if (open.length) {
      var condSel = ui.h("select", { class: "field-input select-fixed" });
      open.forEach(function (c) { condSel.appendChild(ui.h("option", { value: c.policyConditionId }, c.policyConditionId + " — " + c.conditionText)); });
      var actSel = ui.h("select", { class: "field-input select-fixed" });
      [["satisfy", "Mark satisfied"], ["waive", "Waive"], ["breach", "Mark breached"]].forEach(function (a) { actSel.appendChild(ui.h("option", { value: a[0] }, a[1])); });
      var noteInput = ui.h("input", { class: "field-input", placeholder: "Evidence or reason (required)" });
      var actBtn = ui.h("button", { class: "btn", type: "button" }, "Apply");
      actBtn.addEventListener("click", function () {
        var fn = actSel.value === "satisfy" ? PAS.satisfyPolicyCondition : actSel.value === "waive" ? PAS.waivePolicyCondition : PAS.breachPolicyCondition;
        result(fn(policy.id, condSel.value, noteInput.value));
      });
      var actRow = ui.h("div", { class: "mt-13", style: { display: "flex", flexWrap: "wrap", gap: "9px", alignItems: "flex-end" } });
      actRow.appendChild(ui.field({ label: "Open condition" }, condSel));
      actRow.appendChild(ui.field({ label: "Action" }, actSel));
      actRow.appendChild(ui.field({ label: "Evidence or reason" }, noteInput));
      actRow.appendChild(actBtn);
      wrap.appendChild(actRow);
    }
    wrap.appendChild(msg);
    return wrap;
  }

  function recordsSection(policy, rerender) {
    var body = [];
    body.push(ui.callout("info", "Everything held on this policy: its terms and versions, every transaction and what it changed, premium, the quote it was bound from, and renewals. Rows marked (rebuilt) were reconstructed from the ledger for history recorded before versioning began."));
    var tables = PAS.pasRecordTables(policy);
    var pad = ui.h("div", { class: "mt-18" });
    pad.appendChild(versionLookup(policy));
    body.push(pad);
    var byName = {};
    tables.forEach(function (t) { byName[t.name] = t; });
    PAS.RECORD_GROUPS.forEach(function (g) {
      body.push(ui.h("div", { class: "kpi-section-label mt-18" }, g[0]));
      g[1].forEach(function (name) {
        var t = byName[name];
        if (!t) return;
        var head = ui.h("div", { class: "mt-13 mb-9", id: "pas-" + t.name, style: { display: "flex", flexWrap: "wrap", gap: "9px", alignItems: "center" } });
        head.appendChild(ui.h("strong", {}, PAS.RECORD_TITLES[t.name] || t.name));
        head.appendChild(ui.h("span", { class: "field-hint" }, t.rows.length + " row" + (t.rows.length === 1 ? "" : "s")));
        body.push(head);
        body.push(ui.h("div", { class: "field-hint mb-9" }, PAS.displayNote(t.note)));
        body.push(ui.dataTable({
          columns: t.columns.map(function (c, i) { return PAS.displayHeader(c, i === 0); }),
          rows: t.rows.map(function (r) { return r.map(function (v) { return PAS.displayValue(v); }); }),
          emptyText: "Nothing recorded for this policy.", wrapCells: true,
        }));
        if (t.name === "policy_condition" && PAS.isOnPolicyStatus(policy.status)) body.push(conditionForms(policy, rerender));
      });
    });
    return section("records", "Policy records", "Terms, versions, transactions, premium, quote and renewal", body);
  }

  /* ================= term history ================= */
  /* policy_term in the Veridex ERD: one row per term, each pointing at the term it renewed. A term
     older than every recorded renewal has no premium on file, and says so rather than guessing. */
  function termsSection(policy) {
    var table = ui.dataTable({
      columns: ["Term", "Effective", "Expiration", "Premium", "Status", { label: "Renewed from", what: "The term this one replaced." }, { label: "Transactions", what: "Ledger rows written during this term." }, { label: "Versions", what: "Policy versions for this term: current ones, and ones replaced by later changes." }],
      rows: (policy.terms || []).slice().reverse().map(function (t) {
        return [
          ui.h("span", { class: "cell-id" }, t.termId || ("Term " + t.termNumber)),
          PAS.fmtDate(t.effectiveDate), PAS.fmtDate(t.expirationDate),
          t.premium == null ? "Not recorded" : PAS.money(t.premium),
          PAS.statusLabel(t.status || policy.status),
          t.priorTermId || "—",
          String(PAS.txnsInTerm(policy, t).length),
          (function () {
            var vs = (policy.versions || []).filter(function (v) { return v.termNumber === t.termNumber; });
            var cur = vs.filter(function (v) { return !v.supersededAt; }).length;
            return cur + " current" + (vs.length > cur ? ", " + (vs.length - cur) + " superseded" : "");
          })(),
        ];
      }),
    });
    return section("terms", "Term history", "Newest term first. Earlier terms are closed and never change.", table);
  }

  /* ================= as-of view ================= */
  /* ================= cross-references ================= */
  function xrefSection(policy) {
    var body = ui.h("div", {});
    var refs = policy.relatedPolicies || [];
    if (!refs.length) body.appendChild(ui.h("div", { class: "faint-note" }, "No related policies (rewrite, split, merge links appear here)."));
    else refs.forEach(function (rid) {
      var btn = ui.h("button", { class: "btn ghost-link" }, rid);
      btn.addEventListener("click", function () { location.href = "policy-detail.html?policy=" + encodeURIComponent(rid); });
      body.appendChild(btn);
    });
    return section("xref", "Cross-references", null, body);
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", render);
  else render();
})();
