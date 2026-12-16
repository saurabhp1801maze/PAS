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
    if (policy.status === "Bound" && policy.issueFailure) {
      var f = policy.issueFailure, blockers = PAS.issueBlockers(policy);
      var failBox = ui.h("div", { class: "mb-12" });
      failBox.appendChild(ui.callout("bad", f.step + " failed on " + PAS.fmtDate(f.failedOn) + ". " + f.reason + (blockers.length ? " Cannot issue yet: " + blockers.join(" ") : " " + f.check)));
      var issueBtn = ui.h("button", { class: "btn tone-primary", type: "button", disabled: blockers.length > 0 }, "Check & issue");
      issueBtn.addEventListener("click", function () { PAS.promptCheckAndIssue(policy, render); });
      failBox.appendChild(issueBtn);
      page.appendChild(failBox);
    } else if (policy.status === "Bound") {
      /* Bound, not yet issued: say why, and give the person viewing it a way to act on it. */
      var holds = PAS.issueBlockers(policy), payIn = PAS.issuePaymentPaid(policy), over = PAS.requiresManualIssue(policy);
      var pendBox = ui.h("div", { class: "mb-12" });
      var why;
      if (!payIn) why = "Bound, waiting for the first payment. It does not issue on its own until the payment is recorded" + (over ? ", and the premium is over " + PAS.money(PAS.AUTO_ISSUE_PREMIUM_LIMIT) + " so a person has to issue it" : "") + ". You can still issue it by hand, email the broker or set a reminder.";
      else if (holds.length) why = "First payment received. Not issued yet because: " + holds.join(" ") + " Clear or waive it on the issue page and the policy issues automatically" + (over ? ", or a person issues it, as the premium is over " + PAS.money(PAS.AUTO_ISSUE_PREMIUM_LIMIT) : "") + ".";
      else if (over) why = "First payment received and nothing blocks it, but the premium is over " + PAS.money(PAS.AUTO_ISSUE_PREMIUM_LIMIT) + ", so a person has to check and issue it.";
      else why = "First payment received and nothing blocks it. It issues automatically; if it has not, issue it on the issue page.";
      pendBox.appendChild(ui.callout(payIn && !holds.length ? "info" : "warn", why));
      var goBtn = ui.h("button", { class: "btn tone-primary mt-9", type: "button" }, payIn && !holds.length ? "Issue policy" : "Open issue page");
      goBtn.addEventListener("click", function () { location.href = "issue-decision.html?policy=" + encodeURIComponent(policy.id); });
      pendBox.appendChild(goBtn);
      page.appendChild(pendBox);
    }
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

    /* One home per kind of data. Every other place that mentions it links here instead of
       repeating it: cover and conditions on Cover; who is on the policy on Parties; every
       transaction (with its full detail one click away) on Transactions; terms, their versions,
       limits and renewals on Terms & renewals; written, earned and paid-away premium on Premium &
       commission; documents and notices owed on Documents. */
    var tabDefs = [
      ["cover", "Cover"],
      ["parties", "Parties"],
    ];
    if (fleet) tabDefs.push(["vehicles", fleet.isFleet ? "Vehicles & drivers" : "Vehicle & drivers"]);
    if (importedDrivers) tabDefs.push(["drivers", "Drivers"]);
    tabDefs.push(
      ["transactions", "Transactions"],
      ["terms", "Terms & renewals"],
      ["premium", "Premium & commission"],
      ["claims", "Claims & risk"],
      ["documents", "Documents & notices"]
    );

    var rec = PAS.policyRecord(policy);
    var ctx = { sp: sp, rec: rec, rerender: render };
    var sectionFns = {
      cover: function (p) { return coverSection(p, ctx); },
      parties: function (p) { return partiesSection(p, ctx); },
      transactions: function (p) { return transactionsSection(p, ctx); },
      terms: function (p) { return termsSection(p, ctx); },
      premium: function (p) { return premiumSection(p, ctx); },
      claims: function (p) { return claimsSection(p, render); },
      documents: function (p) { return documentsSection(p, render, ctx); },
    };
    if (fleet) sectionFns.vehicles = function () { return vehiclesSection(fleet); };
    if (importedDrivers) sectionFns.drivers = function () { return driversSection(importedDrivers); };
    /* Older links name tabs that were merged: they land on the tab that now holds that data. */
    var ALIASES = { activity: "transactions", ledger: "transactions", financial: "premium", distribution: "premium", xref: "cover", quote: "cover" };
    if (tab === "records") tab = PAS.recordsTab(String(location.hash || "").replace(/^#pas-/, ""));
    tab = ALIASES[tab] || tab;
    var activeTab = sectionFns[tab] ? tab : "cover";

    var tabsRow = ui.h("div", { class: "tabs pd-tabs", role: "tablist" });
    tabDefs.forEach(function (td) {
      var btn = ui.h("button", { class: "tab-btn" + (activeTab === td[0] ? " active" : ""), type: "button", role: "tab", "aria-selected": activeTab === td[0] ? "true" : "false", tabindex: activeTab === td[0] ? "0" : "-1" }, td[1]);
      btn.addEventListener("click", function () { location.href = tabHref(policy.id, td[0]); });
      tabsRow.appendChild(btn);
    });
    tabsRow.addEventListener("keydown", function (e) {
      var items = Array.prototype.slice.call(tabsRow.querySelectorAll("[role=tab]"));
      var i = items.indexOf(document.activeElement);
      if (i === -1 || ["ArrowLeft", "ArrowRight", "Home", "End"].indexOf(e.key) === -1) return;
      e.preventDefault();
      items[e.key === "Home" ? 0 : e.key === "End" ? items.length - 1 : (i + (e.key === "ArrowRight" ? 1 : -1) + items.length) % items.length].focus();
    });
    page.appendChild(tabsRow);
    page.appendChild(sectionFns[activeTab](policy));

    root.appendChild(ui.screen("detail", page));
    /* A link to a specific record (#pas-...) scrolls to it once the tab has rendered. */
    if (location.hash && typeof document.getElementById === "function") {
      var target = document.getElementById(String(location.hash).slice(1));
      if (target && typeof target.scrollIntoView === "function") target.scrollIntoView({ block: "start" });
    }
  }
  function tabHref(policyId, tab, extra) {
    return "policy-detail.html?policy=" + encodeURIComponent(policyId) + "&tab=" + tab + (extra || "");
  }
  /* "See it on another tab" link, used wherever one tab mentions data another tab owns. */
  function goLink(label, href) {
    var a = ui.h("a", { class: "erd-ref", href: href }, label + " →");
    return a;
  }

  /* ================= premium & commission =================
     Earned-basis performance, what each transaction wrote, how it earns month by month, and who
     is paid out of it: one tab instead of three. */
  /* ---- billing plan and payments ---- */
  function billingBlocks(policy, rerender) {
    var plan = PAS.billingPlanOf(policy);
    if (!plan) return [ui.callout("info", "Billing starts when the policy is issued. The billing plan, instalments and payments show here from then on.")];
    var schedule = PAS.paymentSchedule(policy);
    var paid = schedule.filter(function (r) { return r.paid; });
    var overdue = schedule.filter(function (r) { return r.state === "Overdue"; });
    var outstanding = schedule.filter(function (r) { return !r.paid; }).reduce(function (t, r) { return t + r.amount; }, 0);
    var head = rKvs([
      ["Billing plan", ui.pill(plan.isEmi ? "blue" : "gray", plan.label), "EMI splits the premium into equal monthly instalments, the first due on the start date. Full payment is one amount."],
      ["Instalments paid", paid.length + " of " + schedule.length],
      ["Premium collected", PAS.money(paid.reduce(function (t, r) { return t + r.amount; }, 0))],
      ["Not paid yet", PAS.money(outstanding) + (overdue.length ? ", " + overdue.length + " overdue" : "")],
    ]);
    var table = ui.dataTable({
      columns: ["Instalment", "Due", "Amount", "Status", "Paid on", "Last follow-up", ""],
      rows: schedule.map(function (r) {
        var last = PAS.lastFollowUp(policy.id, "payment", r.key);
        var actions = ui.h("span", { style: { display: "inline-flex", gap: "6px", flexWrap: "wrap" } });
        if (!r.paid) {
          var rec = ui.h("button", { class: "btn small", type: "button" }, "Record payment");
          rec.addEventListener("click", function () { ui.recordPaymentDrawer({ row: r, onDone: rerender }); });
          actions.appendChild(rec);
          actions.appendChild(ui.mailButton("Follow up", { policy: policy, kind: "payment", ctx: { instalment: r }, ref: r.key, onDone: rerender }));
          var rem = ui.h("button", { class: "btn small", type: "button", title: "Add a task to chase this instalment" }, "Remind me");
          rem.addEventListener("click", function () {
            var t = PAS.addTask({ title: "Chase instalment " + r.no + " of " + r.of + " on " + policy.id, type: "reminder", due: PAS.addDays(PAS.todayISO(), 2), priority: "High", policyId: policy.id, source: "payment" });
            ui.renderToast(t.ok ? { title: "Reminder set", detail: "See it on the Tasks page", tone: "blue" } : { title: "Could not set reminder", detail: t.error, tone: "red" });
          });
          actions.appendChild(rem);
        }
        return [r.of > 1 ? r.no + " of " + r.of : "Full premium", rDate(r.due), PAS.money(r.amount), ui.paymentStatePill(r), r.paidOn ? rDate(r.paidOn) : "—", last ? rDate(last.sentOn) : "—", actions];
      }),
      emptyText: "No instalments on this policy.",
    });
    var blocks = [head, table];
    if (policy.status === "Bound") {
      var firstPaid = PAS.issuePaymentPaid(policy);
      var limit = PAS.money(PAS.AUTO_ISSUE_PREMIUM_LIMIT);
      var note = firstPaid
        ? (PAS.requiresManualIssue(policy) ? "The first payment is in, but the premium is over " + limit + ", so a person has to check the file and issue it on the Issue desk." : "The first payment is in. The policy issues automatically once nothing else blocks it.")
        : "Bound, but not issued: the first payment has not been received. When it is recorded the policy issues automatically if the premium is within " + limit + " and nothing else blocks it. Above that, or if something blocks it, a person checks and issues it on the Issue desk. Someone can also issue by hand before payment.";
      blocks.unshift(ui.callout(firstPaid ? "info" : "warn", note));
    }
    return [rBlock("Billing plan and payments", "How the premium is paid, and which instalments have come in.", blocks)];
  }
  /* What falls due in each month under the plan, and whether it has been paid. */
  function monthlyBilling(policy) {
    var plan = PAS.billingPlanOf(policy), schedule = PAS.paymentSchedule(policy);
    var wrap = ui.h("div", { class: "mb-10" });
    wrap.appendChild(ui.tipLabel({ text: "Payments by month" + (plan ? ", " + plan.label : ""), what: "Under the billing plan, what is due each month and whether it has been paid.", className: "label-11 block mb-9" }));
    var byMonth = {}, order = [];
    schedule.forEach(function (r) { var m = r.due.slice(0, 7); if (!byMonth[m]) { byMonth[m] = []; order.push(m); } byMonth[m].push(r); });
    wrap.appendChild(ui.dataTable({
      columns: ["Month", "Due", "Paid", "Status"],
      rows: order.map(function (m) {
        var rs = byMonth[m], due = rs.reduce(function (t, r) { return t + r.amount; }, 0), got = rs.filter(function (r) { return r.paid; }).reduce(function (t, r) { return t + r.amount; }, 0);
        var all = rs.every(function (r) { return r.paid; }), late = rs.some(function (r) { return r.state === "Overdue"; });
        return [m, PAS.money(due), PAS.money(got), ui.pill(all ? "green" : late ? "red" : "gray", all ? "Paid" : late ? "Not paid, overdue" : "Not due yet")];
      }),
      emptyText: "No payments are due on this policy.",
    }));
    return wrap;
  }

  function premiumSection(policy, ctx) {
    var rec = ctx.rec;
    var body = [financialKpis(policy)];
    billingBlocks(policy, ctx.rerender).forEach(function (n) { body.push(n); });
    body.push(rAnchor("policy_transaction_premium"));
    var written = rec.transactions.filter(function (t) { return t.written_premium_change != null; }).sort(function (a, b) { return b.seq - a.seq; });
    body.push(rBlock("Written premium by transaction", "What each transaction added to or took off the premium. A cancellation's figure is the premium returned. Open a row for its split by coverage.", ui.dataTable({
      columns: ["Transaction", "Effective", "Written premium change", "Coverages"],
      rows: written.map(function (t) { return ["#" + t.seq + " " + rWord(t.transaction_type), rDate(t.effective_date), rMoney(t.written_premium_change), String(t.premiums.length)]; }),
      onRowClick: function (i) { location.href = tabHref(policy.id, "transactions", "&txn=" + encodeURIComponent(written[i].policy_transaction_id)); },
      emptyText: "Nothing written yet.",
    })));
    body.push(rAnchor("earned_premium"));
    var byCov = {}, order = [];
    rec.earned_premium.forEach(function (r) {
      var c = byCov[r.coverage_name];
      if (!c) { c = byCov[r.coverage_name] = { premium: r.coverage_premium }; order.push(r.coverage_name); }
      c.earned = r.earned_to_date; c.unearned = r.unearned_amount;
    });
    var liveTerm = rec.terms[rec.terms.length - 1];
    body.push(rBlock("Earned premium" + (liveTerm ? ", term " + liveTerm.term_no : ""), "Premium earns day by day while cover runs and stops at a cancellation date. Booked month by month.", ui.dataTable({
      columns: ["Coverage", "Premium", "Earned to date", "Unearned"],
      rows: order.map(function (n) { return [n, rMoney(byCov[n].premium), rMoney(byCov[n].earned), rMoney(byCov[n].unearned)]; }),
      emptyText: "Nothing earned yet: cover has not started, or the premium is not recorded.",
    })));
    if (rec.earned_premium.length) {
      body.push(ui.accordionSection({
        title: "Month by month", sub: rec.earned_premium.length + " movements",
        body: [monthlyBilling(policy), ui.dataTable({
          columns: ["Month", "Coverage", "Earned in the month", "Unearned at month end"],
          rows: rec.earned_premium.map(function (r) { return [r.fiscal_period_id.replace(/^FP-/, ""), r.coverage_name, rMoney(r.earned_amount), rMoney(r.unearned_amount)]; }),
        })],
      }));
    }
    if (rec.charge_earning.length) {
      body.push(rBlock("Fees and taxes earned", "Refundable charges earn like premium; non-refundable ones are earned in full at issue.", ui.dataTable({
        columns: ["Month", "Charge", "Earned", "Unearned", "Refundable if cancelled", "Computed"],
        rows: rec.charge_earning.map(function (r) { return [r.fiscal_period_id.replace(/^FP-/, ""), r.charge_name, rMoney(r.earned_amount), rMoney(r.unearned_amount), rMoney(r.refundable_amount), rWhen(r.computed_at)]; }),
      }), "policy_charge_earning"));
    }
    var split = ui.h("div", { class: "mt-18" });
    split.appendChild(distributionPanel(policy));
    body.push(split);
    return section("premium", "Premium & commission", PAS.money(policy.premium) + " written premium: what it earned, how it was written, and who is paid from it", body);
  }

  function financialKpis(policy) {
    var claims = policy.claims || [];
    var incurred = claims.reduce(function (s, c) { return s + (c.incurred || 0); }, 0);
    var openReserve = claims.filter(function (c) { return c.status === "Open"; }).reduce(function (s, c) { return s + (c.reserved || 0); }, 0);
    var f = PAS.bookFinancials([policy]);
    var lossRatio = PAS.lossRatio([policy]);
    var lossTone = lossRatio >= 0.85 ? "red" : lossRatio >= 0.6 ? "amber" : "green";
    var combinedTone = f.combinedRatio >= 1 ? "red" : f.combinedRatio >= 0.95 ? "amber" : "green";
    return ui.kpiRow([
        { label: "Earned premium", value: PAS.moneyShort(f.earnedPremium), tone: "blue", tip: "This policy's share of premium actually on risk to date, across its whole life." },
        { label: "Incurred claims", value: PAS.moneyShort(incurred - openReserve), tone: "red", tip: "Claims actually paid out, of " + claims.length + " claim" + (claims.length === 1 ? "" : "s") + " on file — reserved amounts are shown separately, in Open reserves." },
        { label: "Open reserves", value: PAS.moneyShort(openReserve), tone: "amber", tip: "Set aside for claims not yet closed. Open reserves + Incurred (paid) = total incurred claims, the figure Loss ratio is actually computed from." },
        { label: "Loss ratio", value: pct(lossRatio), tone: lossTone, tip: "Incurred ÷ earned premium — the earned, not written, basis." },
        { label: "Combined ratio", value: pct(f.combinedRatio), tone: combinedTone, tip: pct(lossRatio) + " loss ratio + " + pct(f.expenseRatio) + " acquisition cost." },
    ]);
  }

  /* ================= where the premium goes ================= */
  /* Three paid parties, not four: Broker (retail commission), MGA facility (the override —
     everything left after the broker's cut), and Carrier (what's left of premium once commission
     is carved out; this app calls the same field "Reinsurer" on the entity-book pages). No
     separate "Vikram & Sons platform margin" line — Vikram & Sons's revenue is a portfolio-level P&L question
     (PAS.bookFinancials' netCommission, what the Dashboard reports), not a party on any one
     transaction, so it doesn't belong in a per-policy "who gets paid" view. */
  function distributionPanel(policy) {
    var direct = PAS.isDirect(policy);
    var split = PAS.premiumShares(policy, policy.premium);
    var rate = split.rate;
    var gross = split.gross;
    function share(x) { return policy.premium ? x / policy.premium : 0; }

    /* Four parties share the premium, largest first: normally the reinsurer, then the carrier, then
       the MGA, then the broker (a policy with no MGA puts the MGA last). Each is linked to its own page where there is one. */
    var parties = [
      { cls: "reinsurer", name: "Reinsurer", who: policy.carrier, href: policy.carrier ? "carriers.html?carrier=" + encodeURIComponent(policy.carrier) : "", amount: split.reinsurer, pct: share(split.reinsurer),
        sub: pct(share(split.reinsurer)) + " of premium" },
      { cls: "carrier", name: "Carrier", who: PAS.ISSUING_CARRIER, href: "", amount: split.carrier, pct: share(split.carrier),
        sub: pct(share(split.carrier)) + " of premium" },
      { cls: "mga", name: "MGA commission", who: split.hasMga ? policy.mga : "", href: split.hasMga && policy.mga ? "mgas.html?mga=" + encodeURIComponent(policy.mga) : "", amount: split.mga, pct: share(split.mga),
        sub: split.hasMga ? pct(share(split.mga)) + " of premium" : "Written direct with the carrier, no MGA to pay" },
      { cls: "broker", name: "Broker commission", who: direct ? "" : policy.producer, href: !direct && policy.producer ? "brokers.html?broker=" + encodeURIComponent(policy.producer) : "", amount: split.broker, pct: share(split.broker),
        sub: direct ? "Direct business, no broker to pay" : pct(share(split.broker)) + " of premium" },
    ].sort(function (x, y) { return y.amount - x.amount; });
    var bar = ui.h("div", { class: "split-bar" }, parties.map(function (x, i) {
      return ui.h("div", { class: "split-seg " + x.cls, style: { width: (x.pct * 100) + "%" }, title: x.name + ": " + money(x.amount) }, x.pct > (i === 0 ? 0.12 : 0.06) ? pct(x.pct) : "");
    }));

    function legendItem(x, rank) {
      var nameEl = ui.h("span", { class: "split-legend-name" }, (rank + 1) + ". " + x.name);
      var sub = ui.h("div", { class: "split-legend-sub" }, [document.createTextNode(x.sub + (x.who ? " · " : ""))]);
      if (x.who) {
        if (x.href) { var a = ui.h("a", { class: "erd-ref", href: x.href }, x.who); sub.appendChild(a); }
        else sub.appendChild(document.createTextNode(x.who));
      }
      return ui.h("div", { class: "split-legend-item" }, [
        ui.h("span", { class: "split-legend-dot " + x.cls }),
        nameEl,
        ui.h("div", { class: "split-legend-val" }, money(x.amount)),
        sub,
      ]);
    }
    var legend = ui.h("div", { class: "split-legend" }, parties.map(legendItem));

    var panel = ui.panel({ title: "Premium split", what: "Who is paid out of this policy's written premium, largest share first: reinsurer, carrier, MGA, broker. Open a name to see that party." }, []);
    var body = panel.querySelector(".panel-body");
    body.appendChild(bar);
    body.appendChild(legend);
    return panel;
  }

  /* ================= cover ================= */
  /* The policy version in force today, as the record holds it (with its lines and parties). */
  function versionInForce(policy, rec) {
    var v = PAS.currentVersion(policy);
    if (!v) return null;
    var found = null;
    rec.terms.forEach(function (t) { t.versions.forEach(function (x) { if (x.policy_version_id === v.policyVersionId) found = x; }); });
    return found;
  }

  function coverSection(policy, ctx) {
    var rec = ctx.rec;
    var ver = versionInForce(policy, rec);
    var liveTerm = rec.terms[rec.terms.length - 1];
    var bucket = liveTerm && liveTerm.limit_buckets[0];
    var panel = ui.panel({ title: "Cover", what: "What the policy insures." }, [rAnchor("policy")]);
    var cb = panel.querySelector(".panel-body");
    cb.appendChild(ui.kv({ k: "Product", v: rRef(rec.policy.product_version_id, policy.product), what: "The product and the version of it this policy is written on." }));
    if (rec.policy.program_name) cb.appendChild(ui.kv({ k: "Program", v: rRef(rec.policy.program_version_id, rec.policy.program_name) }));
    cb.appendChild(ui.kv({ k: "Sum insured", v: policy.sumInsured || "—", what: "The aggregate limit for the term." }));
    if (bucket && bucket.available != null) {
      cb.appendChild(ui.kv({ k: "Limit available this term", v: ui.h("span", { style: { display: "inline-flex", gap: "9px", alignItems: "center", flexWrap: "wrap" } }, [document.createTextNode(PAS.money(bucket.available)), goLink("Limit by term", tabHref(policy.id, "terms", "&term=" + liveTerm.term_no) + "#pas-policy_limit_bucket")]), what: "Sum insured less claim payments on losses in the live term.", why: "Aggregate limits erode as claims are paid." }));
    }
    cb.appendChild(ui.kv({ k: "Premium", v: ui.h("span", { style: { display: "inline-flex", gap: "9px", alignItems: "center", flexWrap: "wrap" } }, [document.createTextNode(PAS.money(policy.premium)), goLink("Premium & commission", tabHref(policy.id, "premium"))]), what: "Annual premium. Fees and taxes are shown separately." }));
    if (liveTerm) {
      cb.appendChild(ui.kv({ k: "Current term", v: ui.h("span", { style: { display: "inline-flex", gap: "9px", alignItems: "center", flexWrap: "wrap" } }, [document.createTextNode("Term " + liveTerm.term_no + ", " + rDate(liveTerm.effective_from) + " → " + rDate(liveTerm.effective_to)), goLink("Terms & renewals", tabHref(policy.id, "terms", "&term=" + liveTerm.term_no))]), what: "How many times this policy has renewed, and the dates of the term now running." }));
    }
    if (ver) cb.appendChild(ui.kv({ k: "Version in force today", v: ui.erdRef(ver.policy_version_id, tabHref(policy.id, "terms", "&term=" + ver.term_no) + "#pas-policy_version", "Open the version history"), what: "Every change opens a new version; the cover below is this version's." }));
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
    var body = [panel];

    /* The cover on the version in force today. A policy not issued yet has no cover in force yet;
       the quote itself is held outside PAS. */
    var covWrap = ui.h("div", { class: "mt-18" });
    covWrap.appendChild(rAnchor("policy_coverage"));
    covWrap.appendChild(rAnchor("policy_line"));
    covWrap.appendChild(rAnchor("policy_coverage_risk"));
    var lines = ver ? ver.lines : [];
    covWrap.appendChild(ui.tipLabel({ text: "Coverage breakdown", what: ver ? "The coverages on version " + ver.version_no + ", in force today: their share of premium, limits and what each insures." : "Not issued yet.", why: "Where the rating source gives no per-coverage figure, the product's fixed percentage split is applied to the policy's own premium.", className: "label-11 block mb-9" }));
    if (lines.length) {
      lines.forEach(function (line) {
        var total = line.annual_premium || 0;
        covWrap.appendChild(ui.dataTable({
          columns: ["Coverage", "Annual premium", "Share", "Limit", "Deductible", "Insures"],
          rows: line.coverages.map(function (c) { return [c.coverage_name, rMoney(c.annual_premium), total ? Math.round(c.annual_premium / total * 100) + "%" : "—", rLimitText(c.limit_json, "limit"), rLimitText(c.deductible_json, "deductible"), rInsures(c.risks, rec.risk_schedule)]; }),
          emptyText: "This product has no coverage split.", wrapCells: true,
        }));
        covWrap.appendChild(ui.h("div", { class: "field-hint mt-13" }, line.lob_name + " · " + PAS.money(line.annual_premium) + " a year · " + rWord(line.status)));
      });
    } else {
      covWrap.appendChild(ui.h("div", { class: "faint-note" }, [document.createTextNode("No cover in force yet.")]));
    }
    body.push(covWrap);

    var charges = [];
    rec.transactions.forEach(function (t) { charges = charges.concat(t.charges); });
    if (charges.length) {
      body.push(rBlock("Fees and taxes", "Charges on top of premium, each payable to its own party. Kept apart from premium.", ui.dataTable({
        columns: ["Charge", "Type", "Payable to", "Amount", "Refundable on cancellation"],
        rows: charges.map(function (c) { return [c.charge_name, rWord(c.charge_type), c.payable_to_name, rMoney(c.amount), c.is_refundable ? "Pro rata" : "No"]; }),
      }), "policy_charge"));
    }

    body.push(ui.h("div", { class: "kpi-section-label mt-18" }, "Conditions"));
    recConditions(rec, policy, ctx.rerender).forEach(function (n) { body.push(n); });

    var refs = policy.relatedPolicies || [];
    if (refs.length) {
      body.push(rBlock("Related policies", "Policies this one was rewritten, split or merged from or into.", ui.h("div", { style: { display: "flex", gap: "9px", flexWrap: "wrap" } }, refs.map(function (rid) { return goLink(rid, "policy-detail.html?policy=" + encodeURIComponent(rid)); }))));
    }
    return section("cover", "Cover", null, body);
  }

  /* ================= parties ================= */
  function partiesSection(policy, ctx) {
    var rec = ctx.rec;
    var panel = ui.panel({ title: "Parties & distribution", what: "Who is insured and who placed the business." }, [rAnchor("policy_party")]);
    var pb = panel.querySelector(".panel-body");
    /* Each party carries its party ID (one per real name across the book). */
    function partyVal(name, role) {
      if (!name || name === "Direct") return name || "—";
      return ui.h("span", { style: { display: "inline-flex", gap: "7px", alignItems: "center", flexWrap: "wrap" } }, [
        document.createTextNode(name),
        ui.erdRef(PAS.partyIdOf(name), null, "Party ID · " + PAS.displayValue(role)),
      ]);
    }
    pb.appendChild(ui.kv({ k: "Named insured", v: partyVal(policy.holder, "named_insured"), what: "The party the policy is issued to." }));
    pb.appendChild(ui.kv({ k: "Account", v: rRef(rec.policy.account_id, rec.policy.account_name), what: "The customer account the policy belongs to." }));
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
    pb.appendChild(ui.kv({ k: "Binding authority", v: rec.policy.baa_id ? rId(rec.policy.baa_id) : "None, written direct", what: "The agreement under which the MGA may bind for the carrier." }));
    pb.appendChild(ui.kv({ k: "Owned by", v: rec.policy.tenant_id + " · " + rec.policy.org_id, mono: true, what: "The tenant and organisation every record on this policy belongs to." }));
    pb.appendChild(ui.kv({ k: "ETag", v: policy.etag || PAS.getPolicyEtag(policy.id), mono: true, what: "Concurrency token for PAS API writes." }));
    pb.appendChild(ui.kv({ k: "Auto-renew", v: policy.autoRenew ? "Yes" : "No" }));
    pb.appendChild(ui.kv({ k: "Status", v: ui.policyBadge(policy) }));
    pb.appendChild(ui.kv({ k: "Market type", v: PAS.marketTypeOf(policy), what: "Admitted, or non-admitted (surplus lines)." }));
    if (PAS.marketTypeOf(policy) === "Non-admitted") pb.appendChild(ui.callout("warn", PAS.NON_ADMITTED_NOTICE));
    if (policy.binder) {
      /* The binder's own facts; the quote itself is held outside PAS. */
      pb.appendChild(ui.tipLabel({ text: "Binder", what: "Provisional cover note — legal evidence of cover until formal issue.", className: "label-11 block mt-13 mb-9" }));
      var br = PAS.bindRequestOf(policy);
      if (br) pb.appendChild(ui.kv({ k: "Bind request", v: ui.h("span", { style: { display: "inline-flex", gap: "7px", alignItems: "center" } }, [ui.erdRef(br.bindRequestId, "", "Bind request"), ui.pill(br.authorityCheckResult === "referred" ? "amber" : "green", br.authorityCheckResult === "referred" ? "Referred" : "Within authority")]), what: "Whether the bind was inside the underwriter's authority or referred." }));
      pb.appendChild(ui.kv({ k: "Binder number", v: policy.binder.number, mono: true }));
      pb.appendChild(ui.kv({ k: "Bound on", v: policy.binder.boundOn ? PAS.fmtDate(policy.binder.boundOn) : "—" }));
      pb.appendChild(ui.kv({ k: "Expiry", v: policy.binder.expiryDate || "—", rule: "Issuing after binder expiry is not permitted — the risk must be re-bound." }));
      var subs = policy.binder.subjectivities || [];
      if (subs.length) {
        var blocking = subs.filter(function (s) { return PAS.subjectivityBlocksIssue(s); }).length;
        var done = subs.filter(function (s) { return s.met || s.waived; }).length;
        pb.appendChild(ui.kv({ k: "Subjectivities", v: ui.h("span", { style: { display: "inline-flex", gap: "9px", alignItems: "center", flexWrap: "wrap" } }, [
          ui.pill(blocking ? "amber" : "green", done + " of " + subs.length + " met or waived" + (blocking ? ", " + blocking + " blocking issue" : "")),
        ]), what: "Conditions on the quote that must be met or waived before issue." }));
      }
    }
    if (policy.packageLines) {
      pb.appendChild(ui.tipLabel({ text: "Package lines", className: "label-11 block mt-13 mb-9" }));
      policy.packageLines.forEach(function (ln) {
        pb.appendChild(ui.kv({ k: ln.line, v: Math.round(ln.premiumShare * 100) + "% of premium" }));
      });
    }
    var dupes = PAS.findDuplicatePolicies(policy.holder, policy.product);
    if (dupes.length > 1) pb.appendChild(ui.callout("warn", "Possible duplicate: " + dupes.length + " active policies for same insured and product."));
    var interests = rec.current_interests.length
      ? rBlock("Additional interests", "Lenders and others with an interest in the insured property, and the notice each is owed.", ui.dataTable({
        columns: ["Party", "Interest", "Loan reference", "Insured item", "Notice", "Form", "In force"],
        rows: rec.current_interests.map(function (a) { return [rRef(a.party_id, a.party_name), rWord(a.interest_type), a.loan_reference, rId(a.risk_object_id), a.notice_required ? a.notice_days + " days" : "Not required", rId(a.form_version_id), rDate(a.effective_from) + " → " + rDate(a.effective_to)]; }),
        wrapCells: true,
      }))
      : ui.h("div", { class: "faint-note mt-13" }, "No additional interests (mortgagee, lienholder, loss payee) are held on this policy.");
    return section("parties", "Parties", null, [panel, rAnchor("policy_additional_interest"), interests]);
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
          v ? ui.erdRef(v.policyVersionId, PAS.recordsHref(policy.id, "policy_version", v.termNumber), "Cover: " + PAS.statusLabel(v.snapshot.status) + ", premium " + (v.snapshot.premium == null ? "not recorded" : PAS.money(v.snapshot.premium))) : "No version in force",
          PAS.money(c.incurred), PAS.money(c.paid), PAS.money(c.reserved)];
      }),
      emptyText: "No claims on file for this policy.",
    }));

    if (claims.length) {
      var moves = [];
      claims.forEach(function (c) {
        (c.movements || []).forEach(function (m) { moves.push({ c: c, m: m }); });
      });
      body.push(ui.tipLabel({ text: "Reserve and payment ledger (" + moves.length + ")", what: "Every reserve change and payment, in the order they happened.", why: "Rows are only ever added. Where the original history was not recorded, rows were rebuilt from the claim's totals and show the claims handler.", className: "label-11 block mt-18 mb-9" }));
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
          { key: "by", label: "By", locked: true, sortValue: function (x) { return x.m.user === "Seed data" || !x.m.user ? PAS.claimHandler(x.c.id) : x.m.user; }, cell: function (x) { return x.m.seeded || !x.m.user || x.m.user === "Seed data" ? PAS.claimHandler(x.c.id) : x.m.user; } },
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
      fields = [activityField("Category", meta.category || "—"), activityField("Channel", meta.channel || "—"), activityField("SLA", PAS.slaTargetLabel(meta.sla), "SLA = Service Level Agreement: the turnaround commitment for this category.")];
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
  /* ================= documents & notices ================= */
  function documentsSection(policy, rerender, ctx) {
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
        } else if ((d.type === "Policy Document" || d.type === "Binder") && d.payload) {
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
        return [nameSpan, d.type, ui.pill("gray", "v" + d.version), PAS.fmtDate(d.generatedAt), ui.pill(deliveryTone, d.deliveryStatus || "Generated"),
          d.transactionId && policy.history.some(function (h) { return h.id === d.transactionId; }) ? ui.erdRef(d.transactionId.slice(0, 12), PAS.recordsHref(policy.id, "policy_transaction", d.transactionId), "Open the transaction") : (d.transactionId ? d.transactionId.slice(0, 12) : "—"),
          docVersion ? ui.erdRef(docVersion.policyVersionId, PAS.recordsHref(policy.id, "policy_version", docVersion.termNumber), "Open the version history") : "—", actions];
      }),
      emptyText: "No documents yet. Issuing the policy generates the schedule and certificate.",
    });
    var rec = ctx.rec;
    var notices = rBlock("Notices owed", "Who must be told about a cancellation or non-renewal, by when, and under what requirement.", recNoticeTable(rec.notice_obligations), "policy_notice_obligation");
    var filings = rec.filing_actions.length
      ? rBlock("State filings", "What each change owes the filing on record with the state.", ui.dataTable({
        columns: ["Filing", "Action", "Because of", "Mandatory", "Required by", "Status", "Submitted", "Resolved", "Filed as", "Waiver"],
        rows: rec.filing_actions.map(function (f) { return [f.filing_name, rWord(f.action_type), rId(f.policy_transaction_id || f.renewal_decision_id), rWord(f.is_mandatory), rDate(f.required_by_date), rStatus(f.status), rDate(f.submitted_at), rDate(f.resolved_at), rId(f.action_filing_submission_id || f.affected_filing_submission_id), f.waiver_reason ? f.waiver_reason + " (" + f.waiver_approval_request_id + ")" : "—"]; }),
        wrapCells: true,
      }), "policy_filing_action")
      : ui.h("div", { class: "faint-note mt-13" }, [rAnchor("policy_filing_action"), document.createTextNode("No state filings (such as SR-22) are held on this policy.")]);
    return section("documents", "Documents & notices", "Every generated version, not just the latest, and the notices the policy owes", [rAnchor("policy_form"), headRow, table, notices, filings]);
  }

  /* ================= transactions =================
     One list of everything that happened on the policy. Opening a row shows that transaction in
     full: its decision, what it recorded, premium written, what changed, its status history and
     any notices it owes. Replaces the separate activity feed, raw ledger and records list. */
  function stopClick(el) { if (el && el.addEventListener) el.addEventListener("click", function (e) { e.stopPropagation(); }); return el; }
  function transactionsSection(policy, ctx) {
    var txnId = ctx.sp.get("txn");
    var h = txnId ? policy.history.find(function (x) { return x.id === txnId; }) : null;
    if (h) return transactionDetail(policy, ctx, h);
    var termFilter = Number(ctx.sp.get("term")) || null;
    var rows = policy.history.slice().sort(function (a, b) { return b.seq - a.seq; }).map(function (x) {
      return { h: x, termNo: x.termNumber || ((PAS.termOnDate(policy, x.date) || {}).termNumber) || policy.termNumber };
    }).filter(function (r) { return !termFilter || r.termNo === termFilter; });
    var body = [rAnchor("policy_transaction")];
    if (termFilter) {
      body.push(ui.h("div", { class: "field-hint mb-9" }, [document.createTextNode("Showing term " + termFilter + " only. "), goLink("Show every term", tabHref(policy.id, "transactions"))]));
    }
    body.push(ui.dataTable({
      columns: [{ label: "Seq", what: "Order within this policy's ledger." }, "Date", "Type", { label: "Recorded as", what: "How this row is recorded on the policy.", why: "A transfer is recorded as an endorsement, a reissue as a correction. Underwriting, bind and submission rows are not policy transactions." }, { label: "Term", what: "The term the row was written in." }, { label: "Version", what: "The policy version this transaction opened, if it changed the policy." }, { label: "Status", what: "Whether this transaction has been applied." }, "Detail", "By", ""],
      rows: rows.map(function (r) {
        var x = r.h;
        var recordedAs = PAS.recordedAsLabel(policy, x);
        var ver = PAS.versionOfTxn(policy, x.id);
        var detail = ui.h("span", { style: { fontSize: "12px", color: "var(--color-ink-secondary)", whiteSpace: "normal", display: "inline-block", maxWidth: "420px" } }, x.detail);
        if (x.meta && x.meta.outOfSequence) detail.appendChild(document.createTextNode(" Out of sequence."));
        return [ui.h("span", { style: { fontFamily: "var(--mono)", fontSize: "11.5px", color: "var(--color-muted)" } }, "#" + x.seq), x.date, ui.modulePill(x.type),
          recordedAs ? ui.h("span", { class: "erd-ref", title: "Reason: " + PAS.displayValue(PAS.erdReasonCodeOf(x)) }, recordedAs) : "—",
          stopClick(ui.erdRef(PAS.termIdOf(policy.id, r.termNo), PAS.recordsHref(policy.id, "policy_term", r.termNo), "Open the term")),
          ver ? stopClick(ui.erdRef(ver.policyVersionId + (ver.supersededAt ? " (superseded)" : ""), PAS.recordsHref(policy.id, "policy_version", ver.termNumber), "Open the version history")) : "—",
          ui.txnStatusBadge(x.status, x.type, x.meta), detail, (x.approvedBy || x.user), ui.cellOpen("Open")];
      }),
      onRowClick: function (i) { location.href = PAS.recordsHref(policy.id, "policy_transaction", rows[i].h.id); },
      emptyText: "Nothing recorded on this policy yet.",
    }));
    return section("transactions", "Transactions", "Everything that happened on this policy, newest first. Open a row for its full detail.", body);
  }

  function transactionDetail(policy, ctx, h) {
    var rec = ctx.rec;
    var t = rec.transactions.find(function (x) { return x.policy_transaction_id === h.id; });
    var body = [];
    body.push(ui.backLink("All transactions", function () { location.href = tabHref(policy.id, "transactions"); }));
    body.push(activityCard(h));
    if (t) {
      body.push(rAnchor("policy_transaction"));
      ["policy_cancellation", "policy_endorsement", "policy_reinstatement", "policy_premium_audit", "policy_transaction_change", "policy_transaction_status_history", "policy_charge"].forEach(function (n) { body.push(rAnchor(n)); });
      recTransaction(rec, t, policy).forEach(function (n) { body.push(n); });
    } else {
      /* Underwriting, submission, bind and servicing rows are workflow, not changes to the policy:
         they have a decision and a status history, nothing else. */
      body.push(rKvs([
        ["Recorded on", rDate(h.date)], ["Status", ui.txnStatusBadge(h.status, h.type, h.meta)], ["By", h.approvedBy || h.user || "—"],
        ["Changes the policy", "No. This is a workflow step, not a policy transaction."],
      ]));
      var hist = (policy.txnStatusHistory || []).filter(function (r) { return r.transactionId === h.id; });
      if (hist.length) body.push(rBlock("Status history", "Every status this row moved through.", ui.dataTable({
        columns: ["From", "To", "When", "By", "Reason"],
        rows: hist.map(function (s) { return [s.fromStatus || "Created", s.toStatus, rWhen(s.changedAt), s.changedBy || "—", s.reason || "—"]; }),
        wrapCells: true,
      })));
    }
    var sorted = policy.history.slice().sort(function (a, b) { return a.seq - b.seq; });
    var idx = sorted.indexOf(h);
    var nav = ui.h("div", { class: "mt-18", style: { display: "flex", gap: "13px", flexWrap: "wrap" } });
    if (idx > 0) nav.appendChild(goLink("Previous: #" + sorted[idx - 1].seq + " " + sorted[idx - 1].type, PAS.recordsHref(policy.id, "policy_transaction", sorted[idx - 1].id)));
    if (idx < sorted.length - 1) nav.appendChild(goLink("Next: #" + sorted[idx + 1].seq + " " + sorted[idx + 1].type, PAS.recordsHref(policy.id, "policy_transaction", sorted[idx + 1].id)));
    body.push(nav);
    return section("transactions", "Transaction #" + h.seq + " · " + (PAS.recordedAsLabel(policy, h) || h.type), h.title || null, body);
  }

  /* ================= policy records (Veridex v4.25 ERD) =================
     The policy as the ERD nests it, from PAS.policyRecord: the policy, each term with its
     versions, cover, parties, limits and forms; each transaction with its own detail; premium;
     conditions; notices; the quote it was bound from; and renewals. Shown in business language,
     one record at a time, never as raw tables. Also: the two-date version lookup the version
     history supports, and the post-bind conditions form. */
  function versionLookup(policy) {
    var wrap = ui.h("div", {});
    wrap.appendChild(ui.tipLabel({ text: "What was in force?", what: "Finds the policy version covering a date.", why: "Leave 'As known on' empty for the record as it stands now. Set it to an earlier date to see what the system said then, before any later backdated change.", className: "label-11 block mb-9" }));
    var onInput = ui.h("input", { class: "field-input", type: "date", value: PAS.todayISO() });
    var knownInput = ui.h("input", { class: "field-input", type: "date" });
    var out = ui.h("div", {});
    var btn = ui.h("button", { class: "btn tone-primary", type: "button", style: { height: "38px" } }, "Look up");
    function show() {
      out.innerHTML = "";
      out.style.marginTop = "13px";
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
    var coverField = ui.field({ label: "Cover on" }, onInput), knownField = ui.field({ label: "As known on (optional)" }, knownInput);
    coverField.style.marginBottom = knownField.style.marginBottom = "0";
    row.appendChild(coverField);
    row.appendChild(knownField);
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
      var docSel = ui.h("select", { class: "field-input select-fixed" });
      docSel.appendChild(ui.h("option", { value: "" }, "None"));
      (policy.documents || []).forEach(function (d) { docSel.appendChild(ui.h("option", { value: d.id }, d.name)); });
      var actBtn = ui.h("button", { class: "btn", type: "button" }, "Apply");
      actBtn.addEventListener("click", function () {
        var fn = actSel.value === "satisfy" ? PAS.satisfyPolicyCondition : actSel.value === "waive" ? PAS.waivePolicyCondition : PAS.breachPolicyCondition;
        result(fn(policy.id, condSel.value, noteInput.value, docSel.value || null));
      });
      var actRow = ui.h("div", { class: "mt-13", style: { display: "flex", flexWrap: "wrap", gap: "9px", alignItems: "flex-end" } });
      actRow.appendChild(ui.field({ label: "Open condition" }, condSel));
      actRow.appendChild(ui.field({ label: "Action" }, actSel));
      actRow.appendChild(ui.field({ label: "Evidence or reason" }, noteInput));
      actRow.appendChild(ui.field({ label: "Evidence document" }, docSel));
      actRow.appendChild(actBtn);
      wrap.appendChild(actRow);
    }
    wrap.appendChild(msg);
    return wrap;
  }

  /* ---- small formatters shared by the record views on every tab ---- */
  function rWord(v) { return v == null || v === "" ? "—" : typeof v === "boolean" ? (v ? "Yes" : "No") : String(PAS.displayValue(String(v))); }
  function rMoney(v) { return v == null ? "—" : PAS.money(v); }
  function rDate(v) { return v ? PAS.fmtDate(String(v).slice(0, 10)) : "—"; }
  function rWhen(v) { return v ? String(v).slice(0, 16).replace("T", " ") : "—"; }
  function rId(v) { return v ? ui.h("span", { class: "cell-id" }, v) : "—"; }
  function rAnchor(name) { return ui.h("span", { id: "pas-" + name }); }
  var STATUS_TONES = {
    current: "green", superseded: "gray", active: "green", completed: "green", satisfied: "green", delivered: "green", accepted: "green", bound: "green", issued: "green",
    pending: "amber", open: "amber", offered: "amber", uw_review: "amber", dispatched: "blue", negotiating: "amber", referred: "amber",
    rejected: "red", breached: "red", failed: "red", declined: "red", nonrenewed: "red", cancelled: "red", waived: "gray", expired: "gray", lapsed: "gray",
  };
  function rStatus(code) { return code ? ui.pill(STATUS_TONES[code] || "gray", rWord(code)) : "—"; }
  function rBlock(title, what, nodes, anchorName) {
    var wrap = ui.h("div", { class: "mt-13" });
    if (anchorName) wrap.appendChild(rAnchor(anchorName));
    wrap.appendChild(ui.tipLabel({ text: title, what: what, className: "label-11 block mb-9" }));
    (Array.isArray(nodes) ? nodes : [nodes]).forEach(function (n) { if (n) wrap.appendChild(n); });
    return wrap;
  }
  function rKvs(pairs) {
    var box = ui.h("div", {});
    pairs.forEach(function (kv) { if (kv) box.appendChild(ui.kv({ k: kv[0], v: kv[1] == null ? "—" : kv[1], what: kv[2], mono: kv[3] })); });
    return box;
  }
  function rRef(id, label) {
    return id ? ui.h("span", { style: { display: "inline-flex", gap: "7px", alignItems: "center", flexWrap: "wrap" } }, [document.createTextNode(label || ""), ui.erdRef(id)]) : (label || "—");
  }
  function rJson(field, json) {
    if (json == null) return "—";
    var v;
    try { v = JSON.parse(json); } catch (e) { return String(json); }
    if (field === "premium" && typeof v === "number") return PAS.money(v);
    if (Array.isArray(v)) return v.length ? v.map(function (x) { return typeof x === "string" ? x : (x && x.name) || JSON.stringify(x); }).join(", ") : "None";
    if (typeof v === "string") return PAS.statusLabel && /^(Active|Cancelled|Expired|Bound)$/.test(v) ? PAS.statusLabel(v) : v;
    return String(v);
  }
  function rLimitText(json, key) {
    if (!json) return "Not held";
    var v = json[key];
    return typeof v === "number" ? PAS.money(v) : String(v);
  }
  function rInsures(risks, schedule) {
    if (!risks || !risks.length) return "—";
    if (risks.length > 3) return risks.length + " " + (schedule ? "risks on the " + schedule.risk_schedule_name.toLowerCase() : "risks");
    return risks.map(function (r) { return r.risk_object_name + " (" + PAS.money(r.object_premium) + ")"; }).join("; ");
  }

  /* ---- one transaction with everything it wrote ---- */
  function recTransaction(rec, t) {
    var body = [];
    body.push(rKvs([
      ["Transaction", rId(t.policy_transaction_id)],
      ["Term", rId(t.policy_term_id)],
      ["Type", rWord(t.transaction_type)],
      ["Reason", rWord(t.transaction_reason_code), "One reason per transaction. The detail below says what kind of change it was."],
      ["Effective", rDate(t.effective_date)],
      ["Recorded on", rDate(t.transaction_date)],
      ["Status", rStatus(t.status)],
      t.premiums.length || t.cancellation || t.reinstatement || t.premium_audit ? ["Currency", ((t.premiums[0] || t.cancellation || t.reinstatement || t.premium_audit) || {}).currency_code, "The currency every amount on this transaction is held in."] : null,
      t.is_out_of_sequence ? ["Out of sequence", "Yes", "Effective before later changes, so it replaced the versions after it."] : null,
      t.supersedes_transaction_id ? ["Replaces", rId(t.supersedes_transaction_id)] : null,
      t.bind_request_id ? ["Bind request", rId(t.bind_request_id)] : null,
      t.source_quote_version_id ? ["Quote version", rId(t.source_quote_version_id)] : null,
      t.rating_result_id ? ["Rating result", rId(t.rating_result_id)] : null,
      ["Request", rId(t.operation_request_id), "The request that created this transaction. Sending the same request again does not create a second one."],
    ]));
    var c = t.cancellation, e = t.endorsement, r = t.reinstatement, a = t.premium_audit;
    if (c) body.push(rBlock("Cancellation", "How the cancellation was worked out.", rKvs([
      ["Reason", c.cancellation_reason], ["Method", rWord(c.cancellation_type)], ["Initiated by", rWord(c.initiated_by)],
      ["Notice sent", rDate(c.notice_sent_date)], ["Cancels on", rDate(c.cancellation_effective_date)], ["Earning rule", rId(c.earning_rule_id)],
      ["Earned premium", rMoney(c.earned_premium)], ["Return premium", rMoney(c.return_premium)], ["Short-rate penalty", rMoney(c.short_rate_penalty)],
      ["Fees retained", rMoney(c.fees_retained)], ["Net refund", rMoney(c.net_refund)],
    ])));
    if (e) body.push(rBlock("Endorsement", "What kind of change was asked for, and by whom.", rKvs([
      ["Change", rWord(e.endorsement_type)], ["Requested on", rDate(e.requested_date)], ["Requested by", e.requested_by_party_id ? rRef(e.requested_by_party_id, e.requested_by) : rWord(e.requested_by)],
    ])));
    if (r) body.push(rBlock("Reinstatement", "The cancellation this undoes, and any gap in cover.", rKvs([
      ["Cancellation", rId(r.cancelled_transaction_id)], ["Gap in cover", r.has_lapse ? rDate(r.lapse_from) + " → " + rDate(r.lapse_to) : "None"],
      ["Conditions met on", rDate(r.conditions_satisfied_date)], ["Reinstatement fee", rMoney(r.reinstatement_fee)],
      r.outstanding_premium_collected != null ? ["Outstanding premium collected", rMoney(r.outstanding_premium_collected)] : null,
    ])));
    if (a) body.push(rBlock("Premium audit", "Deposit premium against the audited premium for the period.", [rKvs([
      ["Audit", rWord(a.audit_type)], ["Method", rWord(a.audit_method)], ["Status", rStatus(a.audit_status)], ["Term", rId(a.policy_term_id)],
      ["Auditor", a.auditor_name ? rRef(a.auditor_party_id, a.auditor_name) : "—"], ["Period", rDate(a.audit_period_start) + " → " + rDate(a.audit_period_end)],
      ["Due", rDate(a.due_date)], ["Completed", rDate(a.completed_date)],
      ["Reported basis", rMoney(a.reported_basis_total)], ["Audited basis", rMoney(a.audited_basis_total)],
      ["Deposit premium", rMoney(a.deposit_premium)], ["Audited premium", rMoney(a.final_earned_premium)], ["Difference", rMoney(a.premium_difference)],
      ["Dispute", rWord(a.dispute_status)], a.dispute_approval_request_id ? ["Dispute approval", rId(a.dispute_approval_request_id)] : null,
      a.complaint_id ? ["Complaint", rId(a.complaint_id)] : null, ["Audit report", rId(a.report_document_id)],
      a.exposures.length ? null : ["Exposures", "None recorded on this audit."],
    ]), a.exposures.length ? ui.dataTable({
      columns: ["Insured item", "Class code", "Exposure", "Reported", "Audited", "Rate applied", "Premium change"],
      rows: a.exposures.map(function (x) { return [x.risk_object_name, rId(x.class_code_id), rId(x.exposure_type_id), rMoney(x.reported_exposure), rMoney(x.audited_exposure), String(x.rate_applied), rMoney(x.premium_delta)]; }),
      wrapCells: true,
    }) : null]));
    if (t.premiums.length) body.push(rBlock("Written premium by coverage", "The premium this transaction wrote, split across the coverages it affects.", ui.dataTable({
      columns: ["Coverage", "Written premium change", "Annual premium after", "Earns from", "Earns to"],
      rows: t.premiums.map(function (pm) { return [pm.coverage_name || "Whole policy", rMoney(pm.written_premium_change), rMoney(pm.annual_premium), rDate(pm.earning_start), rDate(pm.earning_end)]; }),
      wrapCells: true,
    })));
    if (t.charges.length) body.push(rBlock("Fees and taxes", "Charged on top of premium, each payable to its own party.", ui.dataTable({
      columns: ["Charge", "Type", "Payable to", "Amount", "Refundable"],
      rows: t.charges.map(function (ch) { return [ch.charge_name, rWord(ch.charge_type), ch.payable_to_name, rMoney(ch.amount), rWord(ch.is_refundable)]; }),
    })));
    if (t.changes.length) body.push(rBlock("What changed", "Every field this transaction changed, before and after, and what it affects downstream.", ui.dataTable({
      columns: ["Field", "Before", "After", "Affects"],
      rows: t.changes.map(function (ch) {
        var hits = [[ch.rating_impact, "rating"], [ch.uw_impact, "underwriting"], [ch.forms_impact, "forms"], [ch.billing_impact, "billing"]].filter(function (x) { return x[0]; }).map(function (x) { return x[1]; });
        return [rWord(ch.field_path) + (ch.rebuilt ? " (rebuilt)" : ""), rJson(ch.field_path, ch.old_value_json), rJson(ch.field_path, ch.new_value_json), hits.length ? hits.join(", ") : "Nothing downstream"];
      }),
      wrapCells: true,
    })));
    if (t.status_history.length) body.push(rBlock("Status history", "Every status this transaction moved through. Never edited, only added to.", ui.dataTable({
      columns: ["From", "To", "When", "By", "Reason", "Approval"],
      rows: t.status_history.map(function (s) { return [s.from_status ? rWord(s.from_status) : "Created", rWord(s.to_status) + (s.rebuilt ? " (rebuilt)" : ""), rWhen(s.changed_at), s.changed_by || "—", s.reason || "—", s.approval_request_id ? rId(s.approval_request_id) : "—"]; }),
      wrapCells: true,
    })));
    if (t.notice_obligations.length) body.push(rBlock("Notices owed", "Who had to be told about this cancellation, by when, and under what requirement.", recNoticeTable(t.notice_obligations)));
    return body;
  }
  function recNoticeTable(rows) {
    return ui.dataTable({
      columns: ["Notice of", "For", "Recipient", "Required by", "Mandatory", "Days' notice", "Due by", "Status", "Sent", "Delivered", "Waiver"],
      rows: rows.map(function (n) { return [rWord(n.trigger_type), rId(n.cancellation_id || n.renewal_decision_id), n.recipient_name, rWord(n.requirement_source_type), rWord(n.is_mandatory), String(n.notice_days), rDate(n.notice_due_date), rStatus(n.status), rDate(n.dispatched_at), rDate(n.delivered_at), n.waiver_reason ? n.waiver_reason + " (" + n.waiver_approval_request_id + ")" : "—"]; }),
      emptyText: "No notices are owed on this policy.", wrapCells: true,
    });
  }
  /* The documents a condition rests on: the evidence it was met with, or a note that none has arrived. */
  function conditionDocuments(policy, c) {
    var docs = (policy.documents || []).filter(function (d) { return d.id === c.evidence_entity_id; });
    if (docs.length) return ui.h("span", {}, docs.map(function (d) { return d.name; }).join(", "));
    if (c.evidence_entity_id) return rId(c.evidence_entity_id);
    return c.status === "open" ? ui.pill("amber", "Not received") : "—";
  }
  /* Quick check with the broker: an email to ask where an open condition stands and for its documents. */
  function brokerCheck(policy, c, rerender) {
    if (c.status !== "open") return "—";
    var last = PAS.lastFollowUp(policy.id, "condition", c.policy_condition_id);
    var cond = { conditionText: c.condition_text, dueDate: c.due_date, consequence: c.consequence };
    var wrap = ui.h("span", { style: { display: "inline-flex", gap: "8px", alignItems: "center", flexWrap: "wrap" } });
    wrap.appendChild(ui.mailButton("Check with broker", { policy: policy, kind: "condition", ctx: { condition: cond }, ref: c.policy_condition_id, onDone: rerender }));
    if (last) wrap.appendChild(ui.h("span", { class: "faint-note" }, "Last asked " + rDate(last.sentOn)));
    return wrap;
  }
  /* ---- conditions, with what each applies to ---- */
  function recConditions(rec, policy, rerender) {
    var body = [rAnchor("policy_condition")];
    body.push(ui.dataTable({
      columns: ["Condition", "Type", "Due", "If not met", "Applies to", "Status", "Evidence or waiver", "Documents", "Approval", "By", "When", "Broker check"],
      rows: rec.conditions.map(function (c) {
        var scope = c.scopes.length ? c.scopes.map(function (s) { return s.policy_coverage_id || s.risk_object_id || s.risk_schedule_id; }).join(", ") : "Whole policy";
        return [c.condition_text + (c.source_quote_condition_id ? " (from the quote)" : ""), rWord(c.condition_type), rDate(c.due_date), rWord(c.consequence), scope, rStatus(c.status),
          c.waiver_reason || c.evidence || "—", conditionDocuments(policy, c), rId(c.approval_request_id), c.waived_by || c.verified_by || c.created_by || "—", rDate(c.satisfied_at || c.waived_at || c.created_at), brokerCheck(policy, c, rerender)];
      }),
      emptyText: "No conditions on this policy.", wrapCells: true,
    }));
    if (PAS.isOnPolicyStatus(policy.status)) body.push(conditionForms(policy, rerender));
    return body;
  }

  /* ================= terms & renewals =================
     One row per term, each pointing at the term it renewed. Opening a term shows its version
     history, its limit and its renewal case, so term-level data lives in one place. */
  function termsSection(policy, ctx) {
    var rec = ctx.rec;
    var live = rec.terms[rec.terms.length - 1];
    var sel = Number(ctx.sp.get("term")) || (live ? live.term_no : null);
    var lookup = ui.h("div", { class: "panel", style: { marginBottom: "14px" } });
    lookup.appendChild(versionLookup(policy));
    var body = [lookup, rAnchor("policy_term")];
    var ordered = rec.terms.slice().reverse();
    body.push(ui.dataTable({
      columns: ["Term", "Effective", "Expiration", "Premium", "Status", { label: "Renewed from", what: "The term this one replaced." }, { label: "Renewal", what: "Where this term's renewal stands." }, { label: "Transactions", what: "Ledger rows written during this term. Opens them on the Transactions tab." }, { label: "Versions", what: "Current versions, and ones replaced by later changes." }, ""],
      rows: ordered.map(function (t) {
        var src = (policy.terms || []).find(function (x) { return x.termNumber === t.term_no; }) || {};
        var cur = t.versions.filter(function (v) { return v.status === "current"; }).length;
        var txCount = PAS.txnsInTerm(policy, src).length;
        return [
          ui.h("span", { class: "cell-id" }, t.policy_term_id), rDate(t.effective_from), rDate(t.effective_to),
          t.written_premium == null ? "Not recorded" : PAS.money(t.written_premium), PAS.statusLabel(src.status || policy.status),
          t.prior_term_id || "—", t.renewal_status ? rStatus(t.renewal_status) : "—",
          stopClick(goLink(String(txCount), tabHref(policy.id, "transactions", "&term=" + t.term_no))),
          cur + " current" + (t.versions.length > cur ? ", " + (t.versions.length - cur) + " superseded" : ""),
          t.term_no === sel ? ui.pill("blue", "Showing") : ui.cellOpen("Open"),
        ];
      }),
      onRowClick: function (i) { location.href = tabHref(policy.id, "terms", "&term=" + ordered[i].term_no); },
      emptyText: "No terms yet: the policy has not been issued.",
    }));
    var term = rec.terms.find(function (t) { return t.term_no === sel; });
    if (term) body.push(termDetail(policy, rec, term, term === live));
    return section("terms", "Terms & renewals", "Newest term first. Open a term for its versions, limit and renewal.", body);
  }

  function termDetail(policy, rec, term, isLive) {
    var body = [];
    body.push(rKvs([
      ["Cover", rDate(term.effective_from) + " → " + rDate(term.effective_to)],
      ["Renewed from", term.prior_term_id ? goLink(term.prior_term_id, tabHref(policy.id, "terms", "&term=" + (term.term_no - 1))) : "First term"],
      ["Written premium", term.written_premium == null ? "Not recorded" : PAS.money(term.written_premium)],
      ["Status", rStatus(term.status)],
    ]));

    var versions = term.versions.slice().sort(function (a, b) { return b.version_no - a.version_no; });
    body.push(rBlock("Versions", "Each change opens a new version. A backdated change replaces later versions instead of editing them, so the old ones still show what was believed at the time.", ui.dataTable({
      columns: ["Version", "Applies", "Opened by", "Recorded", "Replaced", "Named insured", "Premium", "Status"],
      rows: versions.map(function (v) {
        var opener = rec.transactions.find(function (t) { return t.policy_transaction_id === v.policy_transaction_id; });
        return [rId(v.policy_version_id + (v.rebuilt ? " (rebuilt)" : "")), rDate(v.effective_from) + " → " + rDate(v.effective_to),
          opener ? goLink("#" + opener.seq + " " + rWord(opener.transaction_type) + (v.is_out_of_sequence ? ", out of sequence" : ""), PAS.recordsHref(policy.id, "policy_transaction", opener.policy_transaction_id)) : "—",
          rWhen(v.recorded_at), v.superseded_at ? rWhen(v.superseded_at) : "—", v.named_insured, rMoney(v.premium), rStatus(v.status)];
      }),
      emptyText: "No versions in this term.", wrapCells: true,
    }), "policy_version"));

    term.limit_buckets.forEach(function (b) {
      body.push(rBlock("Limit", "The aggregate limit for the term, worn down by claim payments on losses in it.", rKvs([
        ["Aggregate limit", b.limit_amount == null ? "Not stated as an amount" : PAS.money(b.limit_amount), rWord(b.limit_type) + ", " + rWord(b.limit_basis).toLowerCase() + "."],
        ["Paid against it", PAS.money(b.paid_against)],
        ["Available", b.available == null ? "—" : PAS.money(b.available)],
        ["Status", rStatus(b.status)],
        ["In force", rDate(b.effective_from) + " → " + rDate(b.effective_to)],
        ["Applies to", b.coverages.length ? b.coverages.map(function (c) { return c.coverage_name; }).join(", ") : "Every coverage"],
        ["Reinstatements allowed", String(b.reinstatements_allowed)],
        ["Recoveries restore the limit", rWord(b.recoveries_restore_limit), "Whether money recovered after a claim (salvage, subrogation) is added back to the limit."],
      ]), "policy_limit_bucket"));
    });

    var cases = rec.renewal_cases.filter(function (c) { return c.expiring_policy_term_id === term.policy_term_id; });
    var renewal = [rAnchor("renewal_case"), rAnchor("renewal_decision")];
    if (!cases.length) {
      renewal.push(ui.h("div", { class: "faint-note" }, isLive
        ? "Not in renewal yet. The offer is due " + rDate(PAS.addDays(term.effective_to, -PAS.RENEWAL_LEAD_DAYS)) + ", " + PAS.RENEWAL_LEAD_DAYS + " days before expiry."
        : "This term did not go through a renewal case."));
    }
    cases.forEach(function (c) {
      renewal.push(rKvs([
        ["Renewal case", ui.h("span", { style: { display: "inline-flex", gap: "9px", alignItems: "center" } }, [rId(c.renewal_case_id), rStatus(c.status)])],
        ["New term", c.renewal_policy_term_id ? goLink(c.renewal_policy_term_id, tabHref(policy.id, "terms", "&term=" + (term.term_no + 1))) : "Not yet"],
        ["Assigned to", c.assigned_to || "—"],
        ["Opened by", c.created_by_job_run_id ? rId(c.created_by_job_run_id) : "A user", "The job run that opened the case, when it was not opened by hand."],
        ["Offer due", rDate(c.target_offer_date)], ["Non-renewal notice due", rDate(c.nonrenewal_notice_due_date)],
        ["Proposed product", rId(c.proposed_product_version_id)], ["Proposed risk", rId(c.proposed_risk_version_id)],
        ["Renewal quote", rId(c.renewal_quote_id)],
        ["Ledger row", goLink("Open", PAS.recordsHref(policy.id, "policy_transaction", c.ledger_transaction_id))],
      ]));
      renewal.push(ui.dataTable({
        columns: ["Decision", "Reason", "Detail", "By", "When", "Notice"],
        rows: c.decisions.map(function (d) { return [rWord(d.decision_type), rWord(d.reason_code), d.reason_text || "—", d.decided_by || "—", rDate(d.decided_at), d.notice_document_id ? rId(d.notice_document_id) : "—"]; }),
        emptyText: "No decision yet.", wrapCells: true,
      }));
    });
    body.push(rBlock("Renewal", "The renewal case opened on this term as it approached expiry, and every decision on it.", renewal));

    return ui.panel({ title: "Term " + term.term_no + (isLive ? " (current)" : "") + " · " + rDate(term.effective_from) + " → " + rDate(term.effective_to) }, body);
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", render);
  else render();
})();
