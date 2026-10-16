/* Checks the prototype's data against the Veridex One L3 v4.9 ERD where this branch aligned it:
   policy_term rows (Module 10), the claim reserve/payment ledger (Module 11) and invoices frozen
   at generation (Module 12). Loads the real store with an in-memory sessionStorage. */
var fs = require("fs"), vm = require("vm");

function freshEnv() {
  var mem = {};
  var stub = {
    sessionStorage: {
      getItem: function (k) { return Object.prototype.hasOwnProperty.call(mem, k) ? mem[k] : null; },
      setItem: function (k, v) { mem[k] = String(v); },
      removeItem: function (k) { delete mem[k]; },
    },
    location: { search: "" }, document: { readyState: "complete" }, console: console,
  };
  stub.window = stub;
  vm.createContext(stub);
  ["assets/js/icons.js", "data/policies.js", "assets/js/store.js", "assets/js/pas-extensions.js", "assets/js/pas-erd.js"].forEach(function (f) {
    vm.runInContext(fs.readFileSync(f, "utf8"), stub, { filename: f });
  });
  return stub.PAS;
}

var fails = 0;
function check(label, ok, detail) {
  if (!ok) fails++;
  console.log((ok ? "  PASS  " : "  FAIL  ") + label + (detail ? "   " + detail : ""));
}

var PAS = freshEnv();
var book = PAS.getPolicies();

console.log("\n=== policy_term: one row per term, chained ===");
var multi = book.filter(function (p) { return p.termNumber > 1; });
check("seeded book has policies on term 2+", multi.length > 0, multi.length + " policies");
var allTermsComplete = book.every(function (p) { return p.terms.length === p.termNumber; });
check("every policy has exactly termNumber term rows", allTermsComplete);
var chained = book.every(function (p) {
  return p.terms.every(function (t, i) {
    return t.termId === PAS.termIdOf(p.id, i + 1) && t.priorTermId === (i ? PAS.termIdOf(p.id, i) : null);
  });
});
check("terms are chained by priorTermId", chained);
var noOverlap = book.every(function (p) {
  for (var i = 1; i < p.terms.length; i++) if (p.terms[i].effectiveDate < p.terms[i - 1].expirationDate) return false;
  return true;
});
check("term periods do not overlap", noOverlap);
var liveMirrors = book.every(function (p) {
  var live = p.terms[p.terms.length - 1];
  return live.premium === p.premium && live.effectiveDate === p.effectiveDate && live.status === p.status;
});
check("the live term mirrors the policy's current dates, premium and status", liveMirrors);
var closedPrior = multi.every(function (p) { return p.terms.slice(0, -1).every(function (t) { return t.status !== "Active"; }); });
check("earlier terms are closed, never Active", closedPrior);

console.log("\n=== renewal adds a term and keeps the old one ===");
var target = book.find(function (p) {
  return p.status === "Active" && p.history.some(function (h) { return h.type === "Renewal" && h.status === "Pending"; });
});
if (!target) {
  check("found an Active policy with a pending renewal to decide", false);
} else {
  var pending = target.history.find(function (h) { return h.type === "Renewal" && h.status === "Pending"; });
  var before = { term: target.termNumber, premium: target.premium, eff: target.effectiveDate, exp: target.expirationDate };
  var newPrem = before.premium + 1234;
  PAS.decideRenewal(target.id, pending.id, true, newPrem, PAS.makeAudit("Approve", "Renewal reviewed with updated loss runs"));
  var after = PAS.getPolicy(target.id);
  check("term number advanced", after.termNumber === before.term + 1, before.term + " -> " + after.termNumber);
  check("one more term row", after.terms.length === before.term + 1, String(after.terms.length));
  var closed = after.terms[before.term - 1];
  check("the closed term kept its own premium and dates",
    closed.premium === before.premium && closed.effectiveDate === before.eff && closed.expirationDate === before.exp,
    JSON.stringify({ premium: closed.premium, eff: closed.effectiveDate, exp: closed.expirationDate }));
  check("the closed term is marked Renewed", closed.status === "Renewed", closed.status);
  var opened = after.terms[after.terms.length - 1];
  check("the new term carries the renewed premium", opened.premium === newPrem, String(opened.premium));
  check("the new term points back at the closed one", opened.priorTermId === closed.termId);
  var decided = after.history.find(function (h) { return h.id === pending.id; });
  var kept = decided.meta && decided.meta.lastDecision && /loss runs/.test(decided.meta.lastDecision.comment || "");
  check("the reviewer's comment survives the renewal (it used to be dropped)", !!kept,
    JSON.stringify(decided.meta && decided.meta.lastDecision));
  var beforeRead = JSON.stringify(after.terms[before.term - 1]);
  var reread = JSON.stringify(PAS.getPolicy(target.id).terms[before.term - 1]);
  check("the closed term does not change on a later read", beforeRead === reread);
}

console.log("\n=== ledger rows carry the term they were written in ===");
var p1 = book.find(function (p) { return p.status === "Active"; });
PAS.generateDoc(p1.id, "Policy schedule", "Schedule");
PAS.logService(p1.id, { notes: "Address check", category: "General", channel: "Phone", sla: "2d" });
var last = PAS.getPolicy(p1.id).history.slice(-1)[0];
check("a new ledger row records termNumber", last.termNumber === PAS.getPolicy(p1.id).termNumber, String(last.termNumber));

console.log("\n=== claims: totals come from a movement ledger ===");
var withClaims = PAS.getPolicies().filter(function (p) { return p.claims.length; });
var raw = PAS.CLAIMS_BY_ID;
check("seed claims exist", withClaims.length > 0, withClaims.length + " policies");
var identity = withClaims.every(function (p) {
  return p.claims.every(function (c) { return c.incurred === c.paid + c.reserved; });
});
check("incurred = paid + reserved on every claim", identity);
var allHaveLedger = withClaims.every(function (p) {
  return p.claims.every(function (c) { return c.id && c.movements && c.movements.length; });
});
check("every claim has an id and movements", allHaveLedger);
var seededTotalsKept = withClaims.every(function (p) {
  var src = raw[p.id];
  if (!src) return true;
  return p.claims.length === src.length;
});
check("no seed claim was lost", seededTotalsKept);
var placed = withClaims.filter(function (p) { return p.claims.some(function (c) { return c.termNumber; }); }).length;
check("claims are placed on the term in force on the loss date where one exists", placed > 0, placed + " policies");

var openPol = withClaims.find(function (p) { return p.claims.some(function (c) { return c.status === "Open" && c.reserved > 0; }); });
var oc = openPol.claims.find(function (c) { return c.status === "Open" && c.reserved > 0; });
var startPaid = oc.paid, startRes = oc.reserved, startMoves = oc.movements.length;

var tooBig = PAS.recordClaimPayment(openPol.id, oc.id, startRes + 1, "Insured", "Settlement");
check("a payment above the reserve is refused", tooBig.ok === false, tooBig.error);
var noReason = PAS.setClaimReserve(openPol.id, oc.id, startRes + 500, "");
check("a reserve change without a reason is refused", noReason.ok === false, noReason.error);

var r1 = PAS.setClaimReserve(openPol.id, oc.id, startRes + 500, "Repair estimate came in higher");
var c1 = PAS.getPolicy(openPol.id).claims.find(function (c) { return c.id === oc.id; });
check("raising the reserve adds one movement", r1.ok && c1.movements.length === startMoves + 1);
check("the reserve is the new balance", c1.reserved === startRes + 500, String(c1.reserved));
check("earlier movements are untouched", JSON.stringify(c1.movements.slice(0, startMoves)) === JSON.stringify(oc.movements));

var r2 = PAS.recordClaimPayment(openPol.id, oc.id, 300, "Body shop", "Partial repair");
var c2 = PAS.getPolicy(openPol.id).claims.find(function (c) { return c.id === oc.id; });
check("a payment adds a payment and a reserve reduction", r2.ok && c2.movements.length === startMoves + 3);
check("paid rises by the payment", c2.paid === startPaid + 300, String(c2.paid));
check("reserve falls by the payment", c2.reserved === startRes + 200, String(c2.reserved));
check("incurred = paid + reserved after the payment", c2.incurred === c2.paid + c2.reserved);

var r3 = PAS.closeClaim(openPol.id, oc.id, "Repairs complete");
var c3 = PAS.getPolicy(openPol.id).claims.find(function (c) { return c.id === oc.id; });
check("closing releases the reserve to zero", r3.ok && c3.reserved === 0 && c3.status === "Closed", c3.status + " " + c3.reserved);
check("closing keeps what was paid", c3.paid === startPaid + 300, String(c3.paid));
var r4 = PAS.recordClaimPayment(openPol.id, oc.id, 10, "Insured", "Late bill");
check("a closed claim takes no more payments", r4.ok === false, r4.error);

console.log("\n=== invoices are frozen when generated ===");
var PAS2 = freshEnv();
var withQuote = PAS2.getPolicies().find(function (p) { return p.quote; });
if (!withQuote) {
  /* The seed book may carry no imported quote; give one policy a minimal quote to bill from. */
  var base = PAS2.getPolicies().find(function (p) { return p.status === "Active"; });
  PAS2._patchPolicy(base.id, function (p) {
    return Object.assign({}, p, { quote: { quote: { coveragePremium: p.premium, finalPremium: p.premium, fees: [], discounts: [], surcharges: [] }, coverages: [] } });
  });
  withQuote = PAS2.getPolicy(base.id);
}
var invPolicy = PAS2.generateInvoice(withQuote.id);
var invDoc = invPolicy.documents.filter(function (d) { return d.type === "Invoice"; }).pop();
check("the invoice stores its payload", !!(invDoc.payload && invDoc.payload.frozenAt));
check("the invoice points at the ledger row that billed it",
  invPolicy.history.some(function (h) { return h.id === invDoc.transactionId && h.title === "Invoice generated"; }));
var issued = JSON.stringify(PAS2.invoiceFor(invPolicy, invDoc));
PAS2._patchPolicy(withQuote.id, function (p) { return Object.assign({}, p, { premium: p.premium * 2, holder: "Renamed Holder Ltd" }); });
var later = PAS2.getPolicy(withQuote.id);
var laterDoc = later.documents.find(function (d) { return d.id === invDoc.id; });
check("changing the policy after issue does not change the invoice", JSON.stringify(PAS2.invoiceFor(later, laterDoc)) === issued);
var legacy = Object.assign({}, invDoc, { payload: undefined });
check("an invoice with no stored payload is flagged as recalculated", PAS2.invoiceFor(later, legacy).frozenAt === null);

/* ================= the rest of the PAS schema (pas-erd.js) ================= */
var P = freshEnv();
var all = P.getPolicies();
function currentVersions(p, term) {
  return p.versions.filter(function (v) { return v.termNumber === term && !v.supersededAt; })
    .sort(function (a, b) { return a.effectiveFrom < b.effectiveFrom ? -1 : 1; });
}
function tableOf(p, name) { return P.pasRecordTables(p).find(function (t) { return t.name === name; }); }

console.log("\n=== policy_version: every issued term is covered once, with no gaps or overlaps ===");
var issued = all.filter(function (p) { return P.isOnPolicyStatus(p.status); });
var covered = issued.every(function (p) {
  return p.terms.every(function (t) {
    var cur = currentVersions(p, t.termNumber);
    if (!cur.length || cur[0].effectiveFrom !== t.effectiveDate || cur[cur.length - 1].effectiveTo !== t.expirationDate) return false;
    for (var i = 1; i < cur.length; i++) if (cur[i].effectiveFrom !== cur[i - 1].effectiveTo) return false;
    return true;
  });
});
check("every term of every issued policy is covered end to end", covered, issued.length + " policies");
var mirrors = issued.every(function (p) {
  var live = currentVersions(p, p.termNumber).pop();
  return live.snapshot.premium === p.premium && live.snapshot.holder === p.holder &&
    (["Active", "Cancelled"].indexOf(p.status) === -1 || live.snapshot.status === p.status);
});
check("the latest version matches the policy's premium, insured and status", mirrors);
var preIssue = all.filter(function (p) { return !P.isOnPolicyStatus(p.status) && !p.history.some(function (h) { return h.type === "Issuance"; }); });
check("submissions and binders have no policy_version", preIssue.every(function (p) { return p.versions.length === 0; }), preIssue.length + " checked");

console.log("\n=== a backdated endorsement supersedes later versions, and history still shows what was known ===");
var today = P.todayISO();
var pol = all.find(function (p) {
  return p.status === "Active" && p.effectiveDate <= P.addDays(today, -40) && p.expirationDate > P.addDays(today, 30) &&
    !p.history.some(function (h) { return h.status === "Completed" && (h.date || "") > P.addDays(today, -25); });
});
check("found an Active policy to endorse", !!pol);
var basePrem = pol.premium;
var dLate = P.addDays(today, -10), dEarly = P.addDays(today, -20);
P.raiseEndorsement(pol.id, { effectiveDate: dLate, materiality: "Minor", premiumImpact: 100, changeType: "Add vehicle", requestNote: "Second van", initiatedBy: "Broker", channel: "Portal" });
var afterA = P.getPolicy(pol.id);
var txnA = afterA.history[afterA.history.length - 1];
check("an in-sequence endorsement completes straight away", txnA.status === "Completed" && afterA.premium === basePrem + 100, txnA.status + " " + afterA.premium);
check("the endorsement's coverageAfter is on the ledger row, not the policy",
  !!(txnA.meta && txnA.meta.coverageAfter) && afterA.meta === undefined);
var vA = afterA.versions.find(function (v) { return v.transactionId === txnA.id && !v.supersededAt; });
check("it opens a version from its effective date", !!vA && vA.effectiveFrom === dLate && vA.snapshot.premium === basePrem + 100);
var chA = afterA.txnChanges.find(function (c) { return c.transactionId === txnA.id && c.fieldPath === "premium"; });
check("it records the premium change with its downstream impact", !!chA && chA.oldValue === basePrem && chA.newValue === basePrem + 100 && chA.billingImpact && chA.ratingImpact);

var spin = Date.now(); while (Date.now() - spin < 5) { /* make the two saves land on different milliseconds */ }
var beforeB = new Date().toISOString();
spin = Date.now(); while (Date.now() - spin < 5) { /* spacing */ }

P.raiseEndorsement(pol.id, { effectiveDate: dEarly, materiality: "Minor", premiumImpact: 40, changeType: "Raise limit", requestNote: "Backdated limit change", initiatedBy: "Broker", channel: "Portal" });
var pendB = P.getPolicy(pol.id);
var txnB = pendB.history[pendB.history.length - 1];
check("a backdated endorsement is held as out of sequence", txnB.status === "Pending" && txnB.meta.outOfSequence === true);
P.decideTxn(pol.id, txnB.id, true, P.makeAudit("Approve", "Backdated change confirmed by broker"));
var afterB = P.getPolicy(pol.id);
check("approving it applies the premium", afterB.premium === basePrem + 140, String(afterB.premium));
var oldA = afterB.versions.find(function (v) { return v.policyVersionId === vA.policyVersionId; });
check("the later version is superseded, not edited", !!oldA.supersededAt && oldA.snapshot.premium === basePrem + 100);
var midway = P.addDays(dEarly, 3), afterBoth = P.addDays(dLate, 2), beforeAll = P.addDays(dEarly, -2);
check("in force between the two dates: the backdated change only", P.versionAt(afterB, midway).snapshot.premium === basePrem + 40);
check("in force after both dates: both changes", P.versionAt(afterB, afterBoth).snapshot.premium === basePrem + 140);
check("in force before both: neither", P.versionAt(afterB, beforeAll).snapshot.premium === basePrem);
check("as known before the correction, the later date showed only the first change",
  P.versionAt(afterB, afterBoth, beforeB).snapshot.premium === basePrem + 100);
check("as known before the correction, the backdated period showed no change",
  P.versionAt(afterB, midway, beforeB).snapshot.premium === basePrem);
var vB = afterB.versions.find(function (v) { return v.transactionId === txnB.id && !v.supersededAt; });
check("the backdated version is flagged out of sequence", !!vB && vB.isOutOfSequence === true);
var txB = P.policyTransactions(afterB).find(function (t) { return t.policyTransactionId === txnB.id; });
check("policy_transaction shows it as an out-of-sequence endorse", txB.transactionType === "endorse" && txB.isOutOfSequence === true && txB.transactionReasonCode === "Raise limit");
var statusB = afterB.txnStatusHistory.filter(function (r) { return r.transactionId === txnB.id; }).map(function (r) { return (r.fromStatus || "∅") + "→" + r.toStatus; });
check("status history records Pending then Completed", statusB.join(",") === "∅→Pending,Pending→Completed", statusB.join(","));
var lastB = afterB.txnStatusHistory.filter(function (r) { return r.transactionId === txnB.id; }).pop();
check("the decision reason is kept on the status change", /broker/.test(lastB.reason || ""), lastB.reason);
var stillCovered = (function () {
  var cur = currentVersions(afterB, afterB.termNumber);
  for (var i = 1; i < cur.length; i++) if (cur[i].effectiveFrom !== cur[i - 1].effectiveTo) return false;
  return cur[0].effectiveFrom === afterB.effectiveDate && cur[cur.length - 1].effectiveTo === afterB.expirationDate;
})();
check("the term is still covered with no gaps or overlaps", stillCovered);

console.log("\n=== transfer: new named insured, and one party per real name ===");
var tPol = issued.find(function (p) { return p.status === "Active" && p.id !== pol.id; });
var otherHolder = issued.find(function (p) { return p.holder !== tPol.holder; }).holder;
P.raiseRequest(tPol.id, "Transfer", { initiatedBy: "Insured", channel: "Email", requestNote: "Business sold", reason: "Business Sale" });
var tPend = P.getPolicy(tPol.id).history.slice(-1)[0];
P.decideTransfer(tPol.id, tPend.id, true, otherHolder, P.makeAudit("Approve", "Sale documents checked"));
var tAfter = P.getPolicy(tPol.id);
var tLive = currentVersions(tAfter, tAfter.termNumber).pop();
check("the transfer opens a version with the new named insured", tLive.snapshot.holder === otherHolder);
var partyRows = tableOf(tAfter, "policy_party").rows.filter(function (r) { return r[2] === "named_insured"; });
check("policy_party shows the new named insured on the current version", partyRows.some(function (r) { return r[3] === otherHolder && r[0] === tLive.policyVersionId; }));
var reg = P.partyRegistry();
var regRow = reg.find(function (r) { return r.partyId === P.partyIdOf(otherHolder); });
check("the same name is one party across policies", regRow && regRow.policyIds.indexOf(tPol.id) !== -1 && regRow.policyIds.length >= 2, regRow && regRow.policyIds.length + " policies");
check("party ids are stable", P.partyIdOf(otherHolder) === P.partyIdOf("  " + otherHolder.toUpperCase() + " "));

console.log("\n=== cancellation: cover ends on the effective date ===");
var cPol = issued.find(function (p) { return p.status === "Active" && p.id !== pol.id && p.id !== tPol.id && p.expirationDate > P.addDays(today, 40); });
P.raiseRequest(cPol.id, "Cancellation", { reason: "Insured Request", initiatedBy: "Insured", channel: "Phone", requestNote: "Selling the vehicle" });
var cPend = P.getPolicy(cPol.id).history.slice(-1)[0];
var cEff = P.addDays(today, 5);
var cq = P.cancelQuote(P.getPolicy(cPol.id), "Insured Request", "Insured", cEff);
P.decideCancellation(cPol.id, cPend.id, true, cEff, cq, P.makeAudit("Approve", "Insured confirmed in writing"));
var cAfter = P.getPolicy(cPol.id);
check("the policy is Cancelled", cAfter.status === "Cancelled", cAfter.status);
check("covered up to the cancellation date", P.versionAt(cAfter, P.addDays(cEff, -1)).snapshot.status === "Active");
check("not covered from the cancellation date", P.versionAt(cAfter, cEff).snapshot.status === "Cancelled");
var canRow = tableOf(cAfter, "policy_cancellation").rows.find(function (r) { return r[1] === cPend.id; });
check("policy_cancellation carries the same refund the desk computed", canRow && canRow[11] === P.money(Math.round(cq.refund)), canRow && canRow[11]);

console.log("\n=== reversal records which transaction it reverses ===");
P.reverseTxn(cPol.id, cPend.id);
var rAfter = P.getPolicy(cPol.id);
var rRow = rAfter.history.slice(-1)[0];
check("the reversal row stores reversesTransactionId", rRow.reversesTransactionId === cPend.id);
var rTx = P.policyTransactions(rAfter).find(function (t) { return t.policyTransactionId === rRow.id; });
check("policy_transaction shows it as reverse, pointing at the original", rTx && rTx.transactionType === "reverse" && rTx.reversesTransactionId === cPend.id);

console.log("\n=== policy_condition ===");
var condPol = tAfter;
check("a condition needs text", P.addPolicyCondition(condPol.id, { dueDate: P.addDays(today, 30) }).ok === false);
var added = P.addPolicyCondition(condPol.id, { conditionType: "risk_improvement", text: "Install dash cameras in all units", dueDate: P.addDays(today, 30), consequence: "surcharge" });
check("an issued policy takes a condition", added.ok === true);
var cond = P.getPolicy(condPol.id).conditions[0];
check("it is open on the live term", cond.status === "open" && cond.policyTermId === P.termIdOf(condPol.id, condPol.termNumber));
check("a waiver needs a reason", P.waivePolicyCondition(condPol.id, cond.policyConditionId, "  ").ok === false);
check("a waiver with a reason is recorded with who and when", (function () {
  var r = P.waivePolicyCondition(condPol.id, cond.policyConditionId, "Fleet already has telematics");
  var c = P.getPolicy(condPol.id).conditions[0];
  return r.ok && c.status === "waived" && !!c.waivedBy && !!c.waivedAt && c.waiverReason === "Fleet already has telematics";
})());
check("a waived condition cannot then be satisfied", P.satisfyPolicyCondition(condPol.id, cond.policyConditionId, "photos").ok === false);
check("a submission cannot take a condition", (function () {
  var sub = P.getPolicies().find(function (p) { return !P.isOnPolicyStatus(p.status); });
  return P.addPolicyCondition(sub.id, { text: "x", dueDate: today }).ok === false;
})());

console.log("\n=== quote and bind from an imported quote ===");
var imp = P.importQuote({
  quote: { lob: "Commercial Trucking", state: "TX", ratingVersion: "v2026.03", coveragePremium: 31294, finalPremium: 34866, discounts: [], surcharges: [], fees: [{ name: "Policy fee", amt: 150 }, { name: "MGA fee", amt: 250 }], taxPct: 4.85, tax: 1419 },
  coverages: [{ name: "Auto Liability", subtotal: 21000, factors: [] }, { name: "Physical Damage", subtotal: 10294, factors: [] }],
  issuedQuoteMeta: { quoteNumber: "QT-TRK-2026-89412-v2.0", quoteDate: "2026-09-11", parties: { carrier: "Vikram & Sons", mga: "Vikas & Co", broker: "Arora & Sons", customer: "Ayushi" } },
}, { holder: "Ayushi", producer: "Arora & Sons", carrier: "Vikram & Sons", mga: "Vikas & Co", state: "TX", effectiveDate: today, sumInsured: "$1,000,000" });
var impP = P.getPolicy(imp.id);
var qRow = tableOf(impP, "quote").rows[0];
check("quote_no is the imported quote number", qRow[1] === "QT-TRK-2026-89412-v2.0", qRow[1]);
var qc = tableOf(impP, "quote_charge").rows;
check("quote_charge lists both fees and the tax, apart from premium", qc.length === 3 && qc.some(function (r) { return r[2] === "mga_fee" && r[5] === "Vikas & Co"; }) && qc.some(function (r) { return r[2] === "state_tax"; }));
check("policy_charge carries the same charges onto the policy", tableOf(impP, "policy_charge").rows.length === 3);
var qv = tableOf(impP, "quote_version").rows[0];
check("quote_version separates premium from charges", qv[5] === P.money(34866 - 1819) && qv[6] === P.money(1819), qv[5] + " / " + qv[6]);
var br = tableOf(impP, "bind_request").rows[0];
check("an issued imported policy has a bind_request with an authority result", !!br && (br[5] === "within_authority" || br[5] === "referred"));
var newTx = P.policyTransactions(impP).find(function (t) { return t.transactionType === "new"; });
check("the new-business transaction points at its bind request and quote version", newTx && newTx.bindRequestId === br[0] && newTx.sourceQuoteVersionId === qv[0]);
check("the imported policy has its first version", impP.versions.length === 1 && impP.versions[0].snapshot.premium === impP.premium);
check("the limit bucket reads the sum insured", tableOf(impP, "policy_limit_bucket").rows[0][4] === P.money(1000000));

console.log("\n=== renewal case ===");
var rn = all.find(function (p) { return p.status === "Active" && p.history.some(function (h) { return h.type === "Renewal" && h.status === "Pending"; }) && p.id !== pol.id && p.id !== tPol.id && p.id !== cPol.id; });
var rnPend = rn.history.find(function (h) { return h.type === "Renewal" && h.status === "Pending"; });
var oldTermVersions = JSON.stringify(rn.versions.filter(function (v) { return v.termNumber === rn.termNumber; }));
var caseBefore = tableOf(rn, "renewal_case").rows.find(function (r) { return r[0] === "RNC-" + rnPend.id; });
check("a pending renewal has an open case on the expiring term", caseBefore && caseBefore[1] === P.termIdOf(rn.id, rn.termNumber) && ["uw_review", "offered"].indexOf(caseBefore[6]) !== -1, caseBefore && caseBefore[6]);
P.decideRenewal(rn.id, rnPend.id, true, rn.premium + 500, P.makeAudit("Approve", "Clean loss history"));
var rnAfter = P.getPolicy(rn.id);
var caseAfter = tableOf(rnAfter, "renewal_case").rows.find(function (r) { return r[0] === "RNC-" + rnPend.id; });
check("once renewed the case is accepted and names the new term", caseAfter[6] === "accepted" && caseAfter[2] === P.termIdOf(rn.id, rn.termNumber + 1));
check("the renewal quote carries the renewed premium", tableOf(rnAfter, "quote_version").rows.some(function (r) { return r[0] === "QTE-" + rnPend.id + "-V1" && r[5] === P.money(rn.premium + 500); }));
check("the new term gets its own first version", currentVersions(rnAfter, rn.termNumber + 1).length === 1 && currentVersions(rnAfter, rn.termNumber + 1)[0].snapshot.premium === rn.premium + 500);
check("the closed term's versions are untouched", JSON.stringify(rnAfter.versions.filter(function (v) { return v.termNumber === rn.termNumber; })) === oldTermVersions);

console.log("\n=== subjectivities: waiver, post-bind, carried onto the policy at issue ===");
var bound = P.getPolicies().find(function (p) {
  return p.status === "Bound" && p.binder && P.daysBetween(today, p.binder.expiryDate) >= 0 && !P.requiresManualIssue(p) &&
    p.binder.subjectivities.filter(function (s) { return !s.met; }).length >= 2;
});
if (!bound) {
  /* The seed may have no binder with two open subjectivities; open two on one that is bound. */
  var anyBound = P.getPolicies().find(function (p) { return p.status === "Bound" && p.binder && P.daysBetween(today, p.binder.expiryDate) >= 0 && !P.requiresManualIssue(p); });
  P._patchPolicy(anyBound.id, function (p) {
    return Object.assign({}, p, { binder: Object.assign({}, p.binder, { subjectivities: [{ label: "Signed proposal form", met: false }, { label: "Fleet maintenance records", met: false }] }) });
  });
  bound = P.getPolicy(anyBound.id);
}
var openIdx = bound.binder.subjectivities.map(function (s, i) { return s.met ? -1 : i; }).filter(function (i) { return i >= 0; });
check("found a bound policy with two open subjectivities", openIdx.length >= 2, bound.id);
check("a waiver needs a reason", P.waiveSubjectivity(bound.id, openIdx[0], "").ok === false);
check("moving to post-bind needs a due date", P.setSubjectivityStage(bound.id, openIdx[1], "post_bind", "").ok === false);
var w = P.waiveSubjectivity(bound.id, openIdx[0], "Broker confirmed by phone; paper copy to follow");
var bw = P.getPolicy(bound.id);
var ws = bw.binder.subjectivities[openIdx[0]];
check("the waiver records who, when and why", w.ok && ws.waived && !!ws.waivedBy && !!ws.waivedAt && /paper copy/.test(ws.waiverReason));
check("a waived subjectivity no longer blocks issue", !P.subjectivityBlocksIssue(ws));
var due = P.addDays(today, 21);
var others = bw.binder.subjectivities.map(function (s, i) { return { s: s, i: i }; }).filter(function (x) { return !x.s.met && !x.s.waived && x.i !== openIdx[1]; });
others.forEach(function (x) { P.toggleSubjectivity(bound.id, x.i); });
var moved = P.setSubjectivityStage(bound.id, openIdx[1], "post_bind", due);
var issuedNow = P.getPolicy(bound.id);
check("with nothing pre-bind left open, the policy auto-issues", moved.ok && issuedNow.status === "Active", issuedNow.status);
var carriedCond = issuedNow.conditions.find(function (c) { return c.sourceQuoteConditionId === "QTE-" + bound.id + "-V1-QC" + (openIdx[1] + 1); });
check("the post-bind subjectivity is carried onto the policy as a condition", !!carriedCond && carriedCond.status === "open" && carriedCond.dueDate === due);
check("it names the issue transaction it was carried at", !!carriedCond && issuedNow.history.some(function (h) { return h.id === carriedCond.carriedAtIssue && h.type === "Issuance"; }));
var qcRows = tableOf(issuedNow, "quote_condition").rows;
check("quote_condition shows the waiver and the post-bind stage", qcRows.some(function (r) { return r[7] === "waived" && /paper copy/.test(r[10]); }) && qcRows.some(function (r) { return r[4] === "post_bind" && r[5] === "No"; }));
check("the issued policy has its first version", issuedNow.versions.filter(function (v) { return !v.supersededAt; }).length === 1);

console.log("\n=== quote revisions are quote versions; the latest is what is bound ===");
var sub = P.getPolicies().find(function (p) { return p.status === "Referred"; });
var subPrem = sub.premium;
check("a revision needs a reason", P.reviseQuote(sub.id, subPrem + 1000, "").ok === false);
check("a revision cannot repeat the current premium", P.reviseQuote(sub.id, subPrem, "same").ok === false);
check("first revision is accepted", P.reviseQuote(sub.id, subPrem + 1000, "Added cargo exposure").ok === true);
check("second revision is accepted", P.reviseQuote(sub.id, subPrem + 800, "Broker negotiated a credit").ok === true);
var revised = P.getPolicy(sub.id);
check("the quoted premium is the latest revision", revised.premium === subPrem + 800, String(revised.premium));
var qvs = tableOf(revised, "quote_version").rows;
check("three quote versions: original and two revisions", qvs.length === 3 && qvs[0][5] === P.money(subPrem) && qvs[1][5] === P.money(subPrem + 1000) && qvs[2][5] === P.money(subPrem + 800));
check("earlier versions are superseded, the latest is open", qvs[0][9] === "superseded" && qvs[1][9] === "superseded" && qvs[2][9] === "open");
check("PAS.quoteOf points at the latest version", P.quoteOf(revised).quoteVersionId === "QTE-" + sub.id + "-V3");
var activeQuote = P.getPolicies().find(function (p) { return p.status === "Active"; });
check("a bound policy cannot be re-quoted", P.reviseQuote(activeQuote.id, activeQuote.premium + 1, "late change").ok === false);

console.log("\n=== renewal: insured declining the offer is its own decision ===");
var rn2 = P.getPolicies().find(function (p) { return p.status === "Active" && p.history.some(function (h) { return h.type === "Renewal" && h.status === "Pending"; }); });
var rn2Pend = rn2.history.find(function (h) { return h.type === "Renewal" && h.status === "Pending"; });
P.decideRenewal(rn2.id, rn2Pend.id, false, null, P.makeAudit("Decline", "Insured is moving to another carrier"), { declinedBy: "insured" });
var rn2After = P.getPolicy(rn2.id);
var rn2Case = P.renewalCaseOf(rn2After, rn2Pend.id);
check("the case is declined, not non-renewed", rn2Case && rn2Case.status === "declined", rn2Case && rn2Case.status);
var rn2Dec = tableOf(rn2After, "renewal_decision").rows.find(function (r) { return r[0] === "RND-" + rn2Pend.id; });
check("the decision type is insured_declined_offer", rn2Dec && rn2Dec[3] === "insured_declined_offer", rn2Dec && rn2Dec[3]);
var rn3 = P.getPolicies().find(function (p) { return p.id !== rn2.id && p.status === "Active" && p.history.some(function (h) { return h.type === "Renewal" && h.status === "Pending"; }); });
var rn3Pend = rn3.history.find(function (h) { return h.type === "Renewal" && h.status === "Pending"; });
P.decideRenewal(rn3.id, rn3Pend.id, false, null, P.makeAudit("Decline", "Loss ratio too high to renew"));
var rn3Dec = tableOf(P.getPolicy(rn3.id), "renewal_decision").rows.find(function (r) { return r[0] === "RND-" + rn3Pend.id; });
check("by default a decline is the insurer non-renewing", rn3Dec && rn3Dec[3] === "nonrenew_by_insurer" && P.renewalCaseOf(P.getPolicy(rn3.id), rn3Pend.id).status === "nonrenewed");

console.log("\n=== every screen's shared helpers ===");
var lp = P.getPolicies().find(function (p) { return p.status === "Active" && p.history.some(function (h) { return h.type === "Issuance"; }); });
var issueRow = lp.history.find(function (h) { return h.type === "Issuance"; });
check("an issuance is stored as policy_transaction, type new", P.erdTableOfTxn(lp, issueRow) === "policy_transaction" && P.erdTxnTypeOf(lp, issueRow) === "new");
check("and shown on screen as New business", P.recordedAsLabel(lp, issueRow) === "New business");
check("records links point at the policy's records tab", /policy-detail\.html\?policy=.*&tab=records#pas-policy_version$/.test(P.recordsHref(lp.id, "policy_version")));
check("stored codes display as business words", P.displayValue("within_authority") === "Within authority" && P.displayValue("insured_declined_offer") === "Insured declined offer" && P.displayValue("holder") === "Named insured" && P.displayValue("sumInsured") === "Sum insured" && P.displayValue("POL-2026-0001-V2") === "POL-2026-0001-V2" && P.displayValue("$1,200") === "$1,200");
check("column names display as business words", P.displayHeader("policy_version_id", false) === "Version" && P.displayHeader("policy_condition_id", true) === "ID" && P.displayHeader("is_out_of_sequence", false) === "Out of sequence");
var subRow = lp.history.find(function (h) { return h.type === "Submission"; });
if (subRow) check("a submission row is stored as submission, not policy_transaction", P.erdTableOfTxn(lp, subRow) === "submission" && P.recordedAsLabel(lp, subRow) === null);
var inTerm = P.getPolicies().find(function (p) { return p.status === "Active" && p.effectiveDate <= today && today < p.expirationDate; });
var cvIn = P.currentVersion(inTerm);
check("inside the term, the current version is the one in force today", cvIn && cvIn.effectiveFrom <= today && today < cvIn.effectiveTo);
var outTerm = P.getPolicies().find(function (p) { return P.isOnPolicyStatus(p.status) && p.expirationDate <= today; });
if (outTerm) {
  var cvOut = P.currentVersion(outTerm);
  var latest = outTerm.versions.filter(function (v) { return !v.supersededAt; }).sort(function (a, b) { return a.effectiveFrom < b.effectiveFrom ? -1 : 1; }).pop();
  check("after the term ends, the current version is the latest one", cvOut && cvOut.policyVersionId === latest.policyVersionId);
}
check("versionOfTxn finds the version an issuance opened", P.versionOfTxn(lp, issueRow.id) !== null || lp.termNumber > 1);

console.log("\n=== every PAS table in the ERD is produced ===");
var names = P.pasRecordTables(impP).map(function (t) { return t.name; });
var missing = P.PAS_ERD_TABLE_NAMES.filter(function (n) { return names.indexOf(n) === -1; });
check("all " + P.PAS_ERD_TABLE_NAMES.length + " PAS tables are produced", missing.length === 0, missing.join(", "));
function dollars(x) { return Number(String(x).replace(/[^0-9.-]/g, "")); }
var earnPol = issued.find(function (p) { return p.status === "Active" && tableOf(p, "earned_premium").rows.length; });
var earnLive = earnPol.terms[earnPol.terms.length - 1];
var earnCov = {};
P.coverageBreakdown(Object.assign({}, earnPol, { premium: earnLive.premium })).forEach(function (c) { earnCov[c.name] = c.premium; });
var earned = tableOf(earnPol, "earned_premium").rows;
check("earned plus unearned equals the coverage premium in every row", earned.every(function (r) {
  return dollars(r[3]) >= 0 && dollars(r[4]) >= 0 && dollars(r[3]) + dollars(r[4]) === earnCov[r[1]];
}), earned.length + " rows");
var lastMonth = earned.filter(function (r) { return r[2] === earned[earned.length - 1][2]; });
var onRiskDays = Math.min(P.daysBetween(earnLive.effectiveDate, P.addDays(today, 1)), P.daysBetween(earnLive.effectiveDate, earnLive.expirationDate));
var expectedEarned = Math.round(earnLive.premium * onRiskDays / P.daysBetween(earnLive.effectiveDate, earnLive.expirationDate));
var gotEarned = lastMonth.reduce(function (s, r) { return s + dollars(r[3]); }, 0);
check("earned to date matches days on risk, within rounding", Math.abs(gotEarned - expectedEarned) <= lastMonth.length, gotEarned + " vs " + expectedEarned);

console.log("\n" + (fails ? fails + " FAILURE(S)" : "all ERD-alignment checks passed"));
process.exit(fails ? 1 : 0);
