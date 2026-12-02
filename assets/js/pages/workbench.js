/* Ported from WorkbenchPage in the original App.jsx. */
(function () {
  "use strict";
  var PAS = window.PAS, ui = PAS.ui;
  /* Only policy transactions belong in the audit log — the ledger types that map to a
     policy_transaction in the v4.25 ERD. Submission, Underwriting and Bind happen before there is
     a policy, and Servicing changes nothing on it, so none of them is a policy transaction. */
  var POLICY_TXN_TYPES = ["Issuance", "Endorsement", "Cancellation", "Reinstatement", "Renewal", "Transfer", "Rewrite", "Reissue", "Audit", "Lapse", "Split", "Merge"];
  var ALL_TYPES = ["All"].concat(POLICY_TXN_TYPES);
  /* A renewal notice is a letter, not a transaction: it opens no term. */
  function isPolicyTxn(h) { return POLICY_TXN_TYPES.indexOf(h.type) !== -1 && !(h.meta && h.meta.renewalNotice); }
  /* The only four things a Broker or MGA can actually raise from a desk (see the four Decision
     desks pages) — Submission, Underwriting, Bind, Issuance and every other internal/ops-only
     transaction type never appears as something they requested, so a scoped role's ledger is
     narrowed to just these instead of surfacing machinery they have no part in. */
  var REQUEST_TYPES = ["Endorsement", "Cancellation", "Reinstatement", "Renewal"];
  var STATUSES = ["All", "Completed", "Pending", "Rejected"];

  function render() {
    var spec = PAS.ROLES[PAS.getRole()] || {};
    var scoped = spec.scope && spec.scope !== "all" && spec.scope !== "none";
    var TYPES = scoped ? ["All"].concat(REQUEST_TYPES) : ALL_TYPES;
    var policies = PAS.getScopedPolicies();
    var all = PAS.allTxns(policies).filter(function (t) { return isPolicyTxn(t.h); });
    if (scoped) all = all.filter(function (t) { return REQUEST_TYPES.indexOf(t.h.type) !== -1; });
    var typeF = "All", statusF = "All";

    var page = ui.h("div", {});
    page.appendChild(ui.pageHeader({
      icon: "git-branch", tone: "blue", title: "Audit logs", sub: "The append-only ledger behind every policy",
      what: scoped ? "Every Endorsement, Cancellation, Reinstatement and Renewal request on this book, in sequence — the four request types " + spec.label + " can raise." : "Every policy transaction, in sequence. Submission, underwriting, bind and servicing are not policy transactions, so they are not listed here.",
      why: "Transactions, not modules, are the real unit of work after issue.",
    }));
    page.appendChild(ui.kpiRow([
      { label: "Transactions", value: all.length, tip: "Complete ledger across the book." },
      { label: "Pending", value: all.filter(function (t) { return t.h.status === "Pending"; }).length, tone: "amber", tip: "Held, not applied." },
      { label: "Rejected", value: all.filter(function (t) { return t.h.status === "Rejected"; }).length, tone: "red", tip: "Declined, never applied." },
      { label: "Policies", value: policies.length, tip: "Aggregates in this ledger." },
    ]));

    /* Type ran up to 18 chip bubbles wide (every internal transaction kind, not just the four a
       scoped role can raise) — a dropdown holds that list without wrapping the filter bar onto
       several lines the way the chip row did. Status stays consistent with it as a dropdown too,
       even though its own list is short, rather than mixing two different filter controls in the
       same row. */
    var filterBlock = ui.h("div", { class: "filter-block" });
    var typeGroup = ui.h("div", {});
    typeGroup.appendChild(ui.h("div", { class: "label-11 mb-9" }, "Type"));
    var typeSelect = ui.h("select", { class: "register-select", title: "Type" });
    TYPES.forEach(function (m) { typeSelect.appendChild(ui.h("option", { value: m }, m === "All" ? "All types" : m)); });
    typeSelect.addEventListener("change", function () { typeF = typeSelect.value; pageIndex = 0; buildTable(); });
    typeGroup.appendChild(typeSelect);
    var statusGroup = ui.h("div", {});
    statusGroup.appendChild(ui.h("div", { class: "label-11 mb-9" }, "Status"));
    var statusSelect = ui.h("select", { class: "register-select", title: "Status" });
    STATUSES.forEach(function (m) { statusSelect.appendChild(ui.h("option", { value: m }, m === "All" ? "All statuses" : m)); });
    statusSelect.addEventListener("change", function () { statusF = statusSelect.value; pageIndex = 0; buildTable(); });
    statusGroup.appendChild(statusSelect);
    filterBlock.appendChild(typeGroup);
    filterBlock.appendChild(statusGroup);
    page.appendChild(filterBlock);

    var tableContainer = ui.h("div", {});
    page.appendChild(tableContainer);

    var pageSize = 25, pageIndex = 0;
    function buildTable() {
      typeSelect.value = typeF;
      statusSelect.value = statusF;

      var rows = all.filter(function (t) { return (typeF === "All" || t.h.type === typeF) && (statusF === "All" || (t.h.status || "Completed") === statusF); });
      var total = rows.length;
      var totalPages = Math.max(1, Math.ceil(total / pageSize));
      if (pageIndex >= totalPages) pageIndex = totalPages - 1;
      if (pageIndex < 0) pageIndex = 0;
      var start = pageIndex * pageSize;
      var pageRows = rows.slice(start, start + pageSize);
      tableContainer.innerHTML = "";
      tableContainer.appendChild(ui.dataTable({
        columns: [{ label: "Seq", what: "Monotonic order within the policy." }, "Policy", { label: "Type", what: "Kind of change." },
          { label: "Term", what: "The term the row was written in." },
          { label: "Status", what: "Pending → Completed, or Rejected.", rule: "A completed transaction is final. It is never edited or reversed; a later change is a new transaction." },
          { label: "Effective", what: "Business date the change applies from." },
          { label: "Recorded At", what: "System date and time it was entered.", why: "Storing both makes the ledger bitemporal and as-of queryable." },
          { label: "User By", rule: "Read-only: this log records what happened." }],
        rows: pageRows.map(function (t) {
          var seqSpan = ui.h("span", { style: { fontFamily: "var(--mono)", fontSize: "11.5px", color: "var(--color-muted)" } }, "#" + t.h.seq);
          var policyBtn = ui.h("button", { class: "btn ghost-link", style: { fontFamily: "var(--mono)", fontSize: "11.5px" } }, t.p.id);
          policyBtn.addEventListener("click", function () { location.href = "policy-detail.html?policy=" + encodeURIComponent(t.p.id); });
          /* recordedAt is a full ISO timestamp; PAS.fmtDate only accepts a plain YYYY-MM-DD (it
             appends its own "T00:00:00"), so the date portion has to be sliced off before it goes
             in — PAS.fmtTime parses the full ISO string directly and needs no such slicing. */
          var recordedSpan = ui.h("span", { style: { fontFamily: "var(--mono)", fontSize: "11px", color: "var(--color-muted)" } }, t.h.recordedAt ? PAS.fmtDate(t.h.recordedAt.slice(0, 10)) + ", " + PAS.fmtTime(t.h.recordedAt) : "—");
          var termNo = t.h.termNumber || ((PAS.termOnDate(t.p, t.h.date) || {}).termNumber) || t.p.termNumber;
          return [seqSpan, policyBtn, ui.modulePill(t.h.type), ui.erdRef(PAS.termIdOf(t.p.id, termNo), PAS.recordsHref(t.p.id, "policy_term", termNo)), ui.txnStatusBadge(t.h.status, t.h.type, t.h.meta), PAS.fmtDate(t.h.date), recordedSpan, t.h.user];
        }),
        emptyText: "No transactions match these filters.",
      }));
      if (total > 0) {
        var pager = ui.h("div", { class: "table-pager" });
        var from = start + 1, to = Math.min(total, start + pageSize);
        pager.appendChild(ui.h("span", { class: "table-pager-meta" }, "Showing " + from + "–" + to + " of " + total));
        var nav = ui.h("div", { class: "table-pager-nav" });
        var prev = ui.h("button", { class: "btn small", type: "button", disabled: pageIndex <= 0 }, "← Prev");
        prev.addEventListener("click", function () { if (pageIndex > 0) { pageIndex--; buildTable(); } });
        var next = ui.h("button", { class: "btn small", type: "button", disabled: pageIndex >= totalPages - 1 }, "Next →");
        next.addEventListener("click", function () { if (pageIndex < totalPages - 1) { pageIndex++; buildTable(); } });
        nav.appendChild(prev);
        nav.appendChild(ui.h("span", { class: "table-pager-page" }, "Page " + (pageIndex + 1) + " of " + totalPages));
        nav.appendChild(next);
        pager.appendChild(nav);
        tableContainer.appendChild(pager);
      }
    }
    buildTable();

    var root = document.getElementById("page-content");
    root.innerHTML = "";
    root.appendChild(ui.screen("workbench", page));
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", render);
  else render();
})();
