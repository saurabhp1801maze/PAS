/* Transfer decision — approve moves the holder, decline leaves the policy exactly as it was. */
(function () {
  "use strict";
  var PAS = window.PAS, ui = PAS.ui;

  function render() {
    var sp = new URLSearchParams(location.search);
    var root = document.getElementById("page-content");
    root.innerHTML = "";
    var p = PAS.getPolicy(sp.get("policy"));
    if (!p) { root.appendChild(ui.h("div", { class: "faint-note" }, "Policy not found.")); return; }
    var h = p.history.find(function (x) { return x.id === sp.get("txn"); })
      || p.history.find(function (x) { return x.type === "Transfer" && x.status === "Pending"; });
    if (!h) { root.appendChild(ui.h("div", { class: "faint-note" }, "Transaction not found.")); return; }

    var meta = h.meta || {};
    var page = ui.h("div", {});
    page.appendChild(ui.backLink("Transfer desk", function () { location.href = "transfer.html"; }));
    page.appendChild(ui.recordHead(p, ui.txnStatusBadge(h.status, h.type, h.meta)));

    var left = [];
    left.push(ui.requestOrigin(meta));
    left.push(ui.tipLabel({ text: "Transfer requested", what: "Who the policy currently belongs to, and who it's moving to.", className: "label-11 block mb-10" }));
    /* A transfer is an endorsement of type change_named_insured in the ERD: the policy_party
       named_insured row on the next version points at a different party. */
    function partyCell(name) {
      return name ? ui.h("span", { style: { display: "inline-flex", gap: "7px", alignItems: "center", flexWrap: "wrap" } }, [document.createTextNode(name), ui.erdRef(PAS.partyIdOf(name), null, "party_id")]) : "—";
    }
    left.push(ui.kv({ k: "Current insured", v: partyCell(p.holder), what: "Named insured on the policy today." }));
    left.push(ui.kv({ k: "New insured", v: partyCell(meta.newHolder), what: "Who the policy will belong to if approved.", why: "The same name is the same party across the whole book, so a transfer to an existing customer joins their record." }));
    left.push(ui.kv({ k: "ERD record", v: ui.erdRef("policy_transaction · endorse", PAS.recordsHref(p.id, "policy_endorsement"), "policy_endorsement type change_named_insured"), what: "A transfer is recorded as an endorsement of type change_named_insured, opening a new policy version." }));
    left.push(ui.kv({ k: "Reason", v: meta.reason || "—", what: "Why the transfer is being requested." }));

    var right = [];
    right.push(ui.tipLabel({ text: "What approval will do", what: "The exact side effects of pressing the button.", why: "Nothing hidden — a transfer is a compound operation, same as issue.", className: "label-11 block mb-10" }));
    [["Named insured → " + (meta.newHolder || "new holder"), "send"], ["Policy ID, term dates and ledger history unchanged", "shield-check"], ["Policy schedule regenerated under the new name", "file-check-2"], ["policyTransferred published to Billing, Documents, CRM, Reinsurance", "zap"]].forEach(function (pair) {
      var row = ui.h("div", { class: "effect-row" });
      row.appendChild(PAS.icon(pair[1], { size: 13 }));
      row.appendChild(ui.h("span", {}, pair[0]));
      right.push(row);
    });
    var noteWrap = ui.h("div", { class: "mt-13" });
    noteWrap.appendChild(ui.callout("info", "Continuity is preserved deliberately: cancelling this policy and writing a new one for \"" + (meta.newHolder || "the new insured") + "\" would break the append-only history a regulator can ask to see. A transfer keeps the same policy ID and the same ledger — this decision is simply appended to it."));
    right.push(noteWrap);

    right.push(ui.decisionTrailSide(PAS.decisionTrailFor(p, h.id)));

    function flash(action) {
      return { title: action + " recorded", detail: p.id + " · " + h.id, tone: action === "Decline" ? "red" : action === "Approve" ? "green" : "blue" };
    }
    function decide(approve, comment) {
      var audit = PAS.makeAudit(approve ? "Approve" : "Decline", comment);
      return PAS.api.call("POST", "/api/v1/policies/" + p.id + "/transfers", { decision: approve ? "approved" : "rejected", newHolder: meta.newHolder, note: comment },
        { module: "Transfer", policyId: p.id, statusCode: 200, label: (approve ? "Approve" : "Decline") + " transfer — " + p.holder, response: approve ? { txnId: h.id, status: "completed", previousHolder: p.holder, newHolder: meta.newHolder, events: ["policyTransferred"] } : { txnId: h.id, status: "rejected" } })
        .then(function () {
          PAS.decideTransfer(p.id, h.id, approve, meta.newHolder, audit);
          ui.flashThenGo("transfer.html", flash(approve ? "Approve" : "Decline"));
        });
    }
    function hold(action) {
      return function (result) {
        var comment = result && typeof result === "object" ? result.comment : result;
        var category = (result && typeof result === "object" && result.category) || "";
        PAS.recordHeldDecision(p.id, h.id, action, comment, "Transfer", "", category);
        ui.renderToast(flash(action));
        render();
      };
    }

    page.appendChild(ui.decisionLayout(left, right, [
      ui.confirmable(p.id, h.id, "Approve", { label: "Approve transfer", tone: "primary", icon: "send", onRun: function (c) { return decide(true, c); }, disabled: !meta.newHolder, disabledReason: "No new named insured was given with this request." }),
      ui.confirmable(p.id, h.id, "Decline", { label: "Decline", tone: "red", icon: "ban", onRun: function (c) { return decide(false, c); } }),
      ui.confirmable(p.id, h.id, "Escalate", { label: "Escalate", icon: "arrow-up-right", showCategory: true, onRun: hold("Escalate") }),
      ui.confirmable(p.id, h.id, "Request More Information", { label: "Request more information", icon: "corner-up-left", showCategory: true, onRun: hold("Request More Information") }),
    ]));

    root.appendChild(ui.screen("transfer-desk", page));
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", render);
  else render();
})();
