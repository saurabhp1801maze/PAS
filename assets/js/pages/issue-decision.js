/* Ported from IssueDecision in the original App.jsx. */
(function () {
  "use strict";
  var PAS = window.PAS, ui = PAS.ui;

  function render() {
    var sp = new URLSearchParams(location.search);
    var root = document.getElementById("page-content");
    root.innerHTML = "";
    var p = PAS.getPolicy(sp.get("policy"));
    if (!p) { root.appendChild(ui.h("div", { class: "faint-note" }, "Policy not found.")); return; }

    var subs = (p.binder && p.binder.subjectivities) || [];
    /* Only a pre-bind subjectivity that is neither met nor waived blocks issue (quote_condition
       blocks_bind in the ERD). Post-bind ones are carried onto the policy as conditions. */
    var unmet = subs.filter(PAS.subjectivityBlocksIssue);
    var postBind = subs.filter(function (s) { return s.stage === "post_bind" && !s.met && !s.waived; });
    var bindReq = PAS.bindRequestOf(p);
    var quote = PAS.quoteOf(p);
    var expired = PAS.daysBetween(PAS.todayISO(), p.binder.expiryDate) < 0;
    var gates = [
      { label: "Status is BOUND", ok: p.status === "Bound", why: "Only a bound risk can be issued." },
      { label: "Binder not expired", ok: !expired, why: "Binder runs to " + p.binder.expiryDate + "." },
      { label: "Pre-bind subjectivities met or waived", ok: unmet.length === 0, why: unmet.length ? ("Outstanding: " + unmet.map(function (s) { return s.label; }).join(", ")) : (postBind.length ? postBind.length + " post-bind condition" + (postBind.length === 1 ? "" : "s") + " will carry onto the policy." : "All conditions cleared.") },
      { label: "Compliance & sanctions clear", ok: true, why: "Screening returned no hits." },
      { label: "Document template available", ok: true, why: "Schedule and certificate templates resolved for this product." },
    ];
    /* Payment is not one of the five hard gates: a person may still issue by hand before the money
       arrives. It only decides whether the system issues on its own. */
    var paid = PAS.issuePaymentPaid(p);
    var firstDue = (PAS.paymentSchedule(p) || [])[0] || null;
    gates.push({ label: "First payment received", ok: paid, soft: true, why: paid ? "The first instalment is in." : "Not received" + (firstDue ? ": " + PAS.money(firstDue.amount) + " due " + PAS.fmtDate(firstDue.due) : "") + ". The system will not issue on its own until it is." });
    var failure = p.issueFailure;
    var canIssue = gates.every(function (g) { return g.ok || g.soft; });

    var page = ui.h("div", {});
    page.appendChild(ui.backLink("Issue desk", function () { location.href = "issue.html"; }));
    page.appendChild(ui.recordHead(p, canIssue ? (failure ? ui.pill("red", "Issue failed — check & issue", "alert-triangle") : ui.pill("green", "Ready to issue", "check-circle-2")) : ui.pill("red", unmet.length + " blocking", "alert-triangle")));

    var left = [];
    if (failure) {
      left.push(ui.h("div", { class: "mb-12" }, ui.callout("bad", failure.step + " failed on " + PAS.fmtDate(failure.failedOn) + ". " + failure.reason + " " + failure.check)));
    }
    if (!paid) {
      var payBox = ui.h("div", { class: "mb-12" });
      payBox.appendChild(ui.callout("warn", "Bound, but the first payment has not been received, so it will not issue on its own. " + (PAS.requiresManualIssue(p) ? "The premium is also over the " + PAS.money(PAS.AUTO_ISSUE_PREMIUM_LIMIT) + " automatic limit, so a person has to issue it. " : "Once the payment is recorded it issues automatically if nothing else blocks it. ") + "Meanwhile you can email to ask what to do, set a reminder, or issue by hand."));
      var payActs = ui.h("div", { class: "mt-9", style: { display: "flex", flexWrap: "wrap", gap: "9px" } });
      if (firstDue) {
        var recBtn = ui.h("button", { class: "btn small tone-green", type: "button" }, "Record payment");
        recBtn.addEventListener("click", function () { ui.recordPaymentDrawer({ row: firstDue, onDone: function () { render(); } }); });
        payActs.appendChild(recBtn);
        payActs.appendChild(ui.mailButton("Email about payment", { policy: p, kind: "payment", ctx: { instalment: firstDue }, ref: firstDue.key, onDone: render }));
      }
      var remBtn = ui.h("button", { class: "btn small", type: "button" }, "Remind me");
      remBtn.addEventListener("click", function () {
        var r = PAS.addTask({ title: "Chase first payment on " + p.id, type: "reminder", due: PAS.addDays(PAS.todayISO(), 2), priority: "High", policyId: p.id, source: "payment" });
        ui.renderToast(r.ok ? { title: "Reminder set", detail: "Chase first payment on " + p.id + " in 2 days", tone: "blue" } : { title: "Could not set reminder", detail: r.error, tone: "red" });
      });
      payActs.appendChild(remBtn);
      payBox.appendChild(payActs);
      left.push(payBox);
    }
    left.push(ui.tipLabel({ text: "Issue gates", what: "Every gate must pass before a policy can be issued.", rule: "Issue is blocked, not warned — an unmet gate disables the button.", className: "label-11 block mb-10" }));
    gates.forEach(function (g) {
      var row = ui.h("div", { class: "gate-row" });
      var icon = PAS.icon(g.ok ? "check-circle-2" : "x-circle", { size: 15, color: g.ok ? "var(--color-success)" : "var(--color-danger)" });
      icon.classList.add("gate-icon");
      row.appendChild(icon);
      var body = ui.h("div", {});
      body.appendChild(ui.h("div", { class: "gate-label" + (g.ok ? "" : " fail") }, g.label));
      body.appendChild(ui.h("div", { class: "gate-why" }, g.why));
      row.appendChild(body);
      left.push(row);
    });
    var subWrap = ui.h("div", { class: "mt-15" });
    subWrap.appendChild(ui.tipLabel({ text: "Subjectivities", what: "Conditions on the quote. A pre-bind one must be met or waived before issue; a post-bind one is carried onto the policy as a condition.", why: "Tick to clear — in production each is evidence-backed, not a checkbox.", className: "label-11 block mb-9" }));
    subs.forEach(function (s, i) {
      var row = ui.h("div", { style: { display: "flex", alignItems: "center", gap: "9px", flexWrap: "wrap" } });
      row.appendChild(ui.checkboxRow({ checked: s.met, label: s.label, onChange: function () { PAS.toggleSubjectivity(p.id, i); render(); } }));
      if (s.waived) row.appendChild(ui.pill("gray", "Waived by " + s.waivedBy));
      else if (!s.met) row.appendChild(ui.pill(s.stage === "post_bind" ? "blue" : "amber", s.stage === "post_bind" ? "Post-bind, due " + PAS.fmtDate(s.dueDate) : "Pre-bind — blocks issue"));
      subWrap.appendChild(row);
      if (s.waived && s.waiverReason) subWrap.appendChild(ui.h("div", { class: "field-hint" }, "Waiver reason: " + s.waiverReason));
    });
    var openSubs = subs.map(function (s, i) { return { s: s, i: i }; }).filter(function (x) { return !x.s.met && !x.s.waived; });
    if (openSubs.length) {
      var subSel = ui.h("select", { class: "field-input select-fixed" });
      openSubs.forEach(function (x) { subSel.appendChild(ui.h("option", { value: String(x.i) }, x.s.label)); });
      var actSel = ui.h("select", { class: "field-input select-fixed" });
      [["waive", "Waive"], ["post_bind", "Move to post-bind"], ["pre_bind", "Move back to pre-bind"]].forEach(function (a) { actSel.appendChild(ui.h("option", { value: a[0] }, a[1])); });
      var reasonInput = ui.h("input", { class: "field-input", placeholder: "Waiver reason (for Waive)" });
      var dueInput = ui.h("input", { class: "field-input", type: "date", value: PAS.addDays(PAS.todayISO(), 30) });
      var msg = ui.h("div", { class: "field-hint" });
      var applyBtn = ui.h("button", { class: "btn", type: "button" }, "Apply");
      applyBtn.addEventListener("click", function () {
        var i = Number(subSel.value);
        var res = actSel.value === "waive" ? PAS.waiveSubjectivity(p.id, i, reasonInput.value) : PAS.setSubjectivityStage(p.id, i, actSel.value, dueInput.value);
        if (!res.ok) { msg.textContent = res.error; return; }
        render();
      });
      var actRow = ui.h("div", { class: "mt-13", style: { display: "flex", flexWrap: "wrap", gap: "9px", alignItems: "flex-end" } });
      actRow.appendChild(ui.field({ label: "Subjectivity" }, subSel));
      actRow.appendChild(ui.field({ label: "Action" }, actSel));
      actRow.appendChild(ui.field({ label: "Reason" }, reasonInput));
      actRow.appendChild(ui.field({ label: "Post-bind due" }, dueInput));
      actRow.appendChild(applyBtn);
      subWrap.appendChild(actRow);
      subWrap.appendChild(msg);
    }
    left.push(subWrap);

    var right = [];
    right.push(ui.tipLabel({ text: "Binder", what: "The provisional cover currently protecting this insured.", className: "label-11 block mb-10" }));
    if (bindReq) right.push(ui.kv({ k: "Bind request", v: ui.h("span", { style: { display: "inline-flex", gap: "7px", alignItems: "center", flexWrap: "wrap" } }, [ui.erdRef(bindReq.bindRequestId, PAS.recordsHref(p.id, "bind_request"), "Bind request"), ui.pill(bindReq.authorityCheckResult === "referred" ? "amber" : "green", bindReq.authorityCheckResult === "referred" ? "Referred" : "Within authority")]), what: "The bind request, and whether it was inside the underwriter's authority." }));
    right.push(ui.kv({ k: "Quote bound", v: ui.erdRef(quote.quoteVersionId, PAS.recordsHref(p.id, "quote_version"), "Quote " + quote.quoteNo), what: "The quote version this bind is based on." }));
    right.push(ui.kv({ k: "Binder number", v: p.binder.number, mono: true, what: "Reference for provisional cover." }));
    right.push(ui.kv({ k: "Bound on", v: PAS.fmtDate(p.binder.boundOn), what: "Date provisional cover attached." }));
    right.push(ui.kv({ k: "Expires", v: p.binder.expiryDate, what: "Deadline to formalise.", rule: "Past this date the risk must be re-underwritten and re-bound." }));
    right.push(ui.kv({ k: "Days remaining", v: PAS.daysBetween(PAS.todayISO(), p.binder.expiryDate) + " days", what: "Time left on the binder." }));
    var effWrap = ui.h("div", { class: "mt-15" });
    effWrap.appendChild(ui.tipLabel({ text: "What issuing will do", what: "The exact side effects of pressing the button.", why: "Nothing hidden — issue is a compound operation.", className: "label-11 block mb-10" }));
    var effects = [["Policy status → ACTIVE", "stamp"], ["First policy version opened (" + p.id + "-V1)", "layers"], ["Policy schedule generated & stored", "file-check-2"], ["Certificate of insurance generated", "file-check-2"], ["policyIssued published to Billing, Documents, Reinsurance", "zap"], ["Ledger entry appended — new business", "git-branch"]];
    if (postBind.length) effects.splice(2, 0, [postBind.length + " post-bind subjectivit" + (postBind.length === 1 ? "y" : "ies") + " carried onto the policy as conditions", "clipboard-check"]);
    effects.forEach(function (pair) {
      var row = ui.h("div", { class: "effect-row" });
      row.appendChild(PAS.icon(pair[1], { size: 13 }));
      row.appendChild(ui.h("span", {}, pair[0]));
      effWrap.appendChild(row);
    });
    right.push(effWrap);
    if (!canIssue) right.push(ui.h("div", { class: "mt-12" }, ui.callout("bad", "Issue is blocked. Cover stays provisional under the binder until every gate clears.")));
    right.push(ui.decisionTrailSide(PAS.decisionTrailFor(p, null), p));

    function flash(action) {
      return { title: action + " recorded", detail: p.id, tone: action === "Issue" ? "green" : "blue" };
    }
    function doIssue(comment) {
      var audit = PAS.makeAudit("Issue", comment);
      return PAS.api.call("POST", "/api/v1/policies/" + p.id + "/issue", { generateDocuments: true, note: comment },
        { module: "Issuance", policyId: p.id, statusCode: 200, label: "Issue policy — " + p.holder, response: { policyNumber: p.id, status: "active", documents: ["policy-schedule-v1.pdf", "certificate-of-insurance-v1.pdf"], events: ["policyIssued"] } })
        .then(function () {
          PAS.issuePolicy(p.id, audit);
          ui.flashThenGo("issue.html", flash("Issue"));
        });
    }
    function hold(action) {
      return function (result) {
        var comment = result && typeof result === "object" ? result.comment : result;
        var category = (result && typeof result === "object" && result.category) || "";
        PAS.recordHeldDecision(p.id, null, action, comment, "Issuance", "", category);
        ui.renderToast(flash(action));
        render();
      };
    }

    page.appendChild(ui.decisionLayout(left, right, [
      failure ? (function () {
        var b = ui.h("button", { class: "btn tone-primary", type: "button", disabled: !canIssue }, "Check & issue");
        b.addEventListener("click", function () { PAS.promptCheckAndIssue(p, function () { ui.flashThenGo("issue.html", flash("Issue")); }); });
        return b;
      })() : ui.confirmable(p.id, "—", "Issue", { label: paid ? "Issue policy & generate documents" : "Issue anyway (payment not received)", tone: "primary", icon: "file-check-2", onRun: doIssue, disabled: !canIssue, disabledReason: unmet.length ? ("Outstanding subjectivity: " + unmet.map(function (s) { return s.label; }).join(", ")) : "An issue gate has not passed." }),
      ui.confirmable(p.id, "—", "Escalate", { label: "Escalate", icon: "arrow-up-right", showCategory: true, onRun: hold("Escalate") }),
      ui.confirmable(p.id, "—", "Request More Information", { label: "Request more information", icon: "corner-up-left", showCategory: true, onRun: hold("Request More Information") }),
    ]));

    root.appendChild(ui.screen("issue-desk", page));
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", render);
  else render();
})();
