/* Checks the prototype's data against the Veridex One L3 v4.25 ERD where this branch aligned it:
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
var tRec = P.policyRecord(tAfter);
var tLiveRec = tRec.terms[tRec.terms.length - 1].versions.find(function (v) { return v.policy_version_id === tLive.policyVersionId; });
check("policy_party shows the new named insured on the current version", !!tLiveRec && tLiveRec.parties.some(function (pt) { return pt.role_type === "named_insured" && pt.party_name === otherHolder && pt.party_id === P.partyIdOf(otherHolder); }));
var tTx = tRec.transactions.find(function (t) { return t.policy_transaction_id === tPend.id; });
check("the transfer is an endorse transaction with a change-of-named-insured endorsement", tTx && tTx.transaction_type === "endorse" && tTx.endorsement && tTx.endorsement.endorsement_type === "change_named_insured");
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
var canTx = P.policyRecord(cAfter).transactions.find(function (t) { return t.policy_transaction_id === cPend.id; });
var canRow = canTx && canTx.cancellation;
check("policy_cancellation carries the same refund the desk computed", canRow && canRow.net_refund === Math.round(cq.refund), canRow && canRow.net_refund);
check("the cancellation's written premium is the refund, split across coverages", canTx && canTx.premiums.length > 0 &&
  canTx.premiums.reduce(function (s, r) { return s + r.written_premium_change; }, 0) === canTx.written_premium_change);

console.log("\n=== nothing is ever reversed ===");
check("there is no reverse or rescind action", P.reverseTxn === undefined && P.rescindCancellation === undefined && !(P.ADVANCED_TXN_TYPES && P.ADVANCED_TXN_TYPES.Rescind));
check("the completed cancellation stays completed", P.getPolicy(cPol.id).history.find(function (h) { return h.id === cPend.id; }).status === "Completed");
check("no transaction points at one it reverses", P.policyTransactions(P.getPolicy(cPol.id)).every(function (t) { return t.reversesTransactionId === null && t.transactionType !== "reverse"; }));

console.log("\n=== policy_condition ===");
var condPol = tAfter;
check("a condition needs text", P.addPolicyCondition(condPol.id, { dueDate: P.addDays(today, 30) }).ok === false);
var added = P.addPolicyCondition(condPol.id, { conditionType: "risk_improvement", text: "Install dash cameras in all units", dueDate: P.addDays(today, 30), consequence: "surcharge" });
check("an issued policy takes a condition", added.ok === true);
var cond = P.getPolicy(condPol.id).conditions.find(function (c) { return c.conditionText === "Install dash cameras in all units"; });
check("it is open on the live term", cond.status === "open" && cond.policyTermId === P.termIdOf(condPol.id, condPol.termNumber));
check("a waiver needs a reason", P.waivePolicyCondition(condPol.id, cond.policyConditionId, "  ").ok === false);
check("a waiver with a reason is recorded with who and when", (function () {
  var r = P.waivePolicyCondition(condPol.id, cond.policyConditionId, "Fleet already has telematics");
  var c = P.getPolicy(condPol.id).conditions.find(function (x) { return x.policyConditionId === cond.policyConditionId; });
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
var impRec = P.policyRecord(impP);
var nbQuote = impRec.quotes[0];
check("quote_no is the imported quote number", nbQuote.quote_no === "QT-TRK-2026-89412-v2.0", nbQuote.quote_no);
var qvLatest = nbQuote.versions[nbQuote.versions.length - 1];
var qc = qvLatest.charges;
check("quote_charge lists both fees and the tax, apart from premium", qc.length === 3 && qc.some(function (r) { return r.charge_type === "mga_fee" && r.payable_to_name === "Vikas & Co"; }) && qc.some(function (r) { return r.charge_type === "state_tax"; }));
var polCharges = [];
impRec.transactions.forEach(function (t) { polCharges = polCharges.concat(t.charges); });
check("policy_charge carries the same charges onto the policy, on the issue transaction", polCharges.length === 3 && polCharges.every(function (c) { return impRec.transactions.some(function (t) { return t.transaction_type === "new" && t.policy_transaction_id === c.policy_transaction_id; }); }));
var qv = nbQuote.versions[0];
check("quote_version separates premium from charges", qv.total_premium === 34866 - 1819 && qv.total_charges === 1819, qv.total_premium + " / " + qv.total_charges);
var br = impRec.bind_request;
check("an issued imported policy has a bind_request with an authority result", !!br && (br.authority_check_result === "within_authority" || br.authority_check_result === "referred"));
var newTx = P.policyTransactions(impP).find(function (t) { return t.transactionType === "new"; });
check("the new-business transaction points at its bind request and quote version", newTx && newTx.bindRequestId === br.bind_request_id && newTx.sourceQuoteVersionId === qv.quote_version_id);
check("the imported policy has its first version", impP.versions.length === 1 && impP.versions[0].snapshot.premium === impP.premium);
check("the limit bucket reads the sum insured", impRec.terms[0].limit_buckets[0].limit_amount === 1000000);
check("imported coverages are the quote's own coverages", qvLatest.lines[0].coverages.map(function (c) { return c.coverage_name + ":" + c.premium; }).join(",") === "Auto Liability:21000,Physical Damage:10294");
var impEarn = impRec.charge_earning;
check("a non-refundable fee is earned in full at issue; refundable charges keep a refundable balance",
  impEarn.filter(function (r) { return /Policy fee/.test(r.charge_name); }).every(function (r) { return r.unearned_amount === 0 && r.refundable_amount === 0; }) &&
  impEarn.filter(function (r) { return /MGA fee/.test(r.charge_name); }).every(function (r) { return r.refundable_amount === r.unearned_amount; }));

console.log("\n=== v4.25: ownership and the new columns ===");
var everyRowOwned = P.pasRecordTables(impP).every(function (t) {
  return t.columns[0] === "tenant_id" && t.columns[1] === "org_id" && t.objects.every(function (o) { return !!o.tenant_id && !!o.org_id; });
});
check("every row of every table carries tenant_id and org_id", everyRowOwned);
check("one policy's rows all belong to the same tenant and org, the administering MGA's",
  impRec.policy.administering_name === "Vikas & Co" && P.pasRecordTables(impP).every(function (t) { return t.objects.every(function (o) { return o.tenant_id === impRec.policy.tenant_id && o.org_id === impRec.policy.org_id; }); }));
check("policy_transaction carries operation_request_id and rating_result_id", impRec.transactions.every(function (t) { return /^OPR-/.test(t.operation_request_id); }) && /^RRS-/.test(impRec.transactions[0].rating_result_id));
check("policy_limit_bucket carries recoveries_restore_limit", impRec.terms[0].limit_buckets[0].recoveries_restore_limit === false);
check("quote_version carries calculation_context_hash", nbQuote.versions.every(function (v) { return !!v.calculation_context_hash; }));
check("quote_coverage_risk carries currency", qvLatest.lines[0].coverages.every(function (c) { return c.risks.length && c.risks.every(function (r) { return r.currency === "USD"; }); }));
var covRiskOk = all.filter(function (p) { return P.isOnPolicyStatus(p.status); }).slice(0, 200).every(function (p) {
  var rr = P.policyRecord(p);
  return rr.terms.every(function (t) {
    return t.versions.every(function (v) {
      return v.lines.every(function (l) { return l.coverages.every(function (c) { return c.risks.reduce(function (s, r) { return s + r.object_premium; }, 0) === c.annual_premium; }); });
    });
  });
});
check("each coverage's premium is fully allocated to the risks it insures", covRiskOk);
var autoFleet = all.find(function (p) { var f = P.vehicleFleetFor(p); return f && f.isFleet && P.isOnPolicyStatus(p.status); });
if (autoFleet) {
  var afRec = P.policyRecord(autoFleet);
  check("a fleet's vehicles sit on one vehicle schedule, one risk per vehicle", !!afRec.risk_schedule && afRec.risk_objects.length === P.vehicleFleetFor(autoFleet).vehicles.length);
}
var withNotices = all.map(function (p) { return P.policyRecord(p); }).find(function (r) { return r.notice_obligations.some(function (n) { return n.trigger_type === "cancellation"; }); });
check("insurer cancellations owe notices, due the notice days before the cancellation date", !!withNotices && withNotices.notice_obligations.filter(function (n) { return n.trigger_type === "cancellation"; }).every(function (n) {
  var tx = withNotices.transactions.find(function (t) { return t.cancellation && t.cancellation.policy_cancellation_id === n.cancellation_id; });
  return tx && n.notice_due_date === P.addDays(tx.cancellation.cancellation_effective_date, -n.notice_days) && n.requirement_source_type && n.recipient_party_id;
}));

console.log("\n=== renewal case ===");
var rn = all.find(function (p) { return p.status === "Active" && p.history.some(function (h) { return h.type === "Renewal" && h.status === "Pending"; }) && p.id !== pol.id && p.id !== tPol.id && p.id !== cPol.id; });
var rnPend = rn.history.find(function (h) { return h.type === "Renewal" && h.status === "Pending"; });
var oldTermVersions = JSON.stringify(rn.versions.filter(function (v) { return v.termNumber === rn.termNumber; }));
var caseBefore = P.renewalCaseOf(rn, rnPend.id);
check("a pending renewal has an open case on the expiring term", caseBefore && caseBefore.expiringTermId === P.termIdOf(rn.id, rn.termNumber) && ["uw_review", "offered"].indexOf(caseBefore.status) !== -1, caseBefore && caseBefore.status);
var rnTerm = P.policyRecord(rn).terms.find(function (t) { return t.term_no === rn.termNumber; });
check("the expiring term shows its renewal status", rnTerm && rnTerm.renewal_status === caseBefore.status);
P.decideRenewal(rn.id, rnPend.id, true, rn.premium + 500, P.makeAudit("Approve", "Clean loss history"));
var rnAfter = P.getPolicy(rn.id);
var caseAfter = P.renewalCaseOf(rnAfter, rnPend.id);
check("once renewed the case is accepted and names the new term", caseAfter.status === "accepted" && caseAfter.renewalTermId === P.termIdOf(rn.id, rn.termNumber + 1));
var rnQuote = P.policyRecord(rnAfter).quotes.find(function (q) { return q.quote_id === "QTE-" + rnPend.id; });
check("the renewal quote carries the renewed premium", rnQuote && rnQuote.quote_type === "renewal" && rnQuote.renewal_case_id === "RNC-" + rnPend.id && rnQuote.versions[0].total_premium === rn.premium + 500);
check("the new term gets its own first version", currentVersions(rnAfter, rn.termNumber + 1).length === 1 && currentVersions(rnAfter, rn.termNumber + 1)[0].snapshot.premium === rn.premium + 500);
check("the closed term's versions are untouched", JSON.stringify(rnAfter.versions.filter(function (v) { return v.termNumber === rn.termNumber; })) === oldTermVersions);

console.log("\n=== subjectivities: waiver, post-bind, carried onto the policy at issue ===");
/* Open means still pre-bind and neither met nor waived: the seed also has binders with a waived
   and a post-bind subjectivity, which this walk-through cannot act on again. */
function openSubj(s) { return !s.met && !s.waived && s.stage !== "post_bind"; }
var bound = P.getPolicies().find(function (p) {
  return p.status === "Bound" && p.binder && P.daysBetween(today, p.binder.expiryDate) >= 0 && !P.requiresManualIssue(p) &&
    p.binder.subjectivities.filter(openSubj).length >= 2;
});
if (!bound) {
  /* The seed may have no binder with two open subjectivities; open two on one that is bound. */
  var anyBound = P.getPolicies().find(function (p) { return p.status === "Bound" && p.binder && P.daysBetween(today, p.binder.expiryDate) >= 0 && !P.requiresManualIssue(p); });
  P._patchPolicy(anyBound.id, function (p) {
    return Object.assign({}, p, { binder: Object.assign({}, p.binder, { subjectivities: [{ label: "Signed proposal form", met: false }, { label: "Fleet maintenance records", met: false }] }) });
  });
  bound = P.getPolicy(anyBound.id);
}
var openIdx = bound.binder.subjectivities.map(function (s, i) { return openSubj(s) ? i : -1; }).filter(function (i) { return i >= 0; });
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
/* The first payment must be in before the system issues on its own. */
if (!P.issuePaymentPaid(P.getPolicy(bound.id))) P.recordPayment(bound.id, 1, { paidOn: today, method: "Bank transfer", reference: "TEST-1" });
var moved = P.setSubjectivityStage(bound.id, openIdx[1], "post_bind", due);
var issuedNow = P.getPolicy(bound.id);
check("with nothing pre-bind left open, the policy auto-issues", moved.ok && issuedNow.status === "Active", issuedNow.status);
var carriedCond = issuedNow.conditions.find(function (c) { return c.sourceQuoteConditionId === "QTE-" + bound.id + "-V1-QC" + (openIdx[1] + 1); });
check("the post-bind subjectivity is carried onto the policy as a condition", !!carriedCond && carriedCond.status === "open" && carriedCond.dueDate === due);
check("it names the issue transaction it was carried at", !!carriedCond && issuedNow.history.some(function (h) { return h.id === carriedCond.carriedAtIssue && h.type === "Issuance"; }));
var inQuote = P.policyRecord(issuedNow).quotes[0];
var qcRows = inQuote.versions[inQuote.versions.length - 1].conditions;
check("quote_condition shows the waiver and the post-bind stage", qcRows.some(function (r) { return r.status === "waived" && /paper copy/.test(r.waiver_reason); }) && qcRows.some(function (r) { return r.requirement_stage === "post_bind" && r.blocks_bind === false; }));
var carriedRec = P.policyRecord(issuedNow).conditions.find(function (c) { return c.policy_condition_id === carriedCond.policyConditionId; });
check("the carried condition points back at its quote condition", carriedRec && carriedRec.source_quote_condition_id === carriedCond.sourceQuoteConditionId && qcRows.some(function (q) { return q.quote_condition_id === carriedRec.source_quote_condition_id; }));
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
var qvs = P.policyRecord(revised).quotes[0].versions;
check("three quote versions: original and two revisions", qvs.length === 3 && qvs[0].total_premium === subPrem && qvs[1].total_premium === subPrem + 1000 && qvs[2].total_premium === subPrem + 800);
check("earlier versions are superseded, the latest is open", qvs[0].status === "superseded" && qvs[1].status === "superseded" && qvs[2].status === "open");
check("each revision has its own calculation fingerprint", qvs[0].calculation_context_hash !== qvs[1].calculation_context_hash && qvs[1].calculation_context_hash !== qvs[2].calculation_context_hash);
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
function decisionOf(p, txnId) {
  var c = P.policyRecord(p).renewal_cases.find(function (x) { return x.renewal_case_id === "RNC-" + txnId; });
  return c && c.decisions.find(function (d) { return d.renewal_decision_id === "RND-" + txnId; });
}
var rn2Dec = decisionOf(rn2After, rn2Pend.id);
check("the decision type is insured_declined_offer", rn2Dec && rn2Dec.decision_type === "insured_declined_offer", rn2Dec && rn2Dec.decision_type);
var rn3 = P.getPolicies().find(function (p) { return p.id !== rn2.id && p.status === "Active" && p.history.some(function (h) { return h.type === "Renewal" && h.status === "Pending"; }); });
var rn3Pend = rn3.history.find(function (h) { return h.type === "Renewal" && h.status === "Pending"; });
P.decideRenewal(rn3.id, rn3Pend.id, false, null, P.makeAudit("Decline", "Loss ratio too high to renew"));
var rn3Dec = decisionOf(P.getPolicy(rn3.id), rn3Pend.id);
check("by default a decline is the insurer non-renewing", rn3Dec && rn3Dec.decision_type === "nonrenew_by_insurer" && P.renewalCaseOf(P.getPolicy(rn3.id), rn3Pend.id).status === "nonrenewed");
var rn3Notices = P.policyRecord(P.getPolicy(rn3.id)).notice_obligations.filter(function (n) { return n.renewal_case_id === "RNC-" + rn3Pend.id; });
check("non-renewing owes the insured a notice by the non-renewal notice date", rn3Notices.some(function (n) { return n.trigger_type === "nonrenewal" && n.requirement_source_type === "statute" && n.notice_due_date === P.renewalCaseOf(P.getPolicy(rn3.id), rn3Pend.id).nonrenewalNoticeDue; }));

console.log("\n=== every screen's shared helpers ===");
var lp = P.getPolicies().find(function (p) { return p.status === "Active" && p.history.some(function (h) { return h.type === "Issuance"; }); });
var issueRow = lp.history.find(function (h) { return h.type === "Issuance"; });
check("an issuance is stored as policy_transaction, type new", P.erdTableOfTxn(lp, issueRow) === "policy_transaction" && P.erdTxnTypeOf(lp, issueRow) === "new");
check("and shown on screen as New business", P.recordedAsLabel(lp, issueRow) === "New business");
check("record links go to the tab that owns the record", /policy-detail\.html\?policy=.*&tab=terms#pas-policy_version$/.test(P.recordsHref(lp.id, "policy_version")) &&
  /&tab=transactions&txn=TX1#pas-policy_transaction$/.test(P.recordsHref(lp.id, "policy_transaction", "TX1")) && /&tab=terms&term=2#pas-policy_term$/.test(P.recordsHref(lp.id, "policy_term", 2)) &&
  P.recordsHref(lp.id, "bind_request") === "" && /&tab=cover#pas-policy_coverage$/.test(P.recordsHref(lp.id, "policy_coverage")));
check("every table has a home tab", P.PAS_ERD_TABLE_NAMES.every(function (n) { return P.recordsTab(n) !== "cover" || /^policy(_line|_coverage|_coverage_risk|_charge|_condition|_condition_scope)?$/.test(n); }));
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
var earnPol = issued.find(function (p) { return p.status === "Active" && P.policyRecord(p).earned_premium.length; });
var earnLive = earnPol.terms[earnPol.terms.length - 1];
var earnCov = {};
P.coverageBreakdown(Object.assign({}, earnPol, { premium: earnLive.premium })).forEach(function (c) { earnCov[c.name] = c.premium; });
var earned = P.policyRecord(earnPol).earned_premium;
check("each month's movement is earned in that month; earned to date plus unearned is the coverage premium", earned.every(function (r) {
  return r.movement_type === "period_movement" && /^FP-\d{4}-\d{2}$/.test(r.fiscal_period_id) && r.earned_amount >= 0 && r.unearned_amount >= 0 &&
    r.earned_to_date + r.unearned_amount === earnCov[r.coverage_name] && r.original_fiscal_period_id === null && r.reverses_earned_premium_id === null;
}), earned.length + " rows");
var movementsAddUp = Object.keys(earnCov).every(function (n) {
  var rows = earned.filter(function (r) { return r.coverage_name === n; });
  return rows.reduce(function (s, r) { return s + r.earned_amount; }, 0) === rows[rows.length - 1].earned_to_date;
});
check("the monthly movements add up to earned to date", movementsAddUp);
var lastPeriod = earned[earned.length - 1].fiscal_period_id;
var lastMonth = earned.filter(function (r) { return r.fiscal_period_id === lastPeriod; });
var onRiskDays = Math.min(P.daysBetween(earnLive.effectiveDate, P.addDays(today, 1)), P.daysBetween(earnLive.effectiveDate, earnLive.expirationDate));
var expectedEarned = Math.round(earnLive.premium * onRiskDays / P.daysBetween(earnLive.effectiveDate, earnLive.expirationDate));
var gotEarned = lastMonth.reduce(function (s, r) { return s + r.earned_to_date; }, 0);
check("earned to date matches days on risk, within rounding", Math.abs(gotEarned - expectedEarned) <= lastMonth.length, gotEarned + " vs " + expectedEarned);

console.log("\n=== the seed book has a policy for every scenario, before anyone acts in the app ===");
var S = freshEnv();
var seedBook = S.getPolicies().map(function (p) { return { p: p, r: S.policyRecord(p) }; });
function seedHas(label, fn) {
  var hit = seedBook.find(function (x) { return fn(x.p, x.r); });
  check(label, !!hit, hit ? hit.p.id : "no policy in the seed");
}
function ledger(p, type, status) { return p.history.some(function (h) { return h.type === type && (!status || h.status === status); }); }
function txnOf(r, type) { return r.transactions.find(function (t) { return t.transaction_type === type; }); }
seedHas("policy on term 2", function (p) { return p.termNumber === 2; });
seedHas("policy on term 3 or later", function (p) { return p.termNumber >= 3; });
seedHas("mid-term change: two versions in force in the live term", function (p, r) { var t = r.terms[r.terms.length - 1]; return t.versions.filter(function (v) { return v.status === "current"; }).length >= 2; });
seedHas("out-of-sequence transaction", function (p, r) { return r.transactions.some(function (t) { return t.is_out_of_sequence; }); });
["Completed", "Pending", "Rejected"].forEach(function (k) {
  seedHas("endorsement " + k.toLowerCase(), function (p) { return ledger(p, "Endorsement", k); });
});
seedHas("renewal completed", function (p) { return ledger(p, "Renewal", "Completed") && p.termNumber > 1; });
seedHas("renewal notice sent, renewal offered", function (p, r) { return r.renewal_cases.some(function (c) { return c.status === "offered"; }); });
seedHas("non-renewed by the insurer", function (p, r) { return r.renewal_cases.some(function (c) { return c.status === "nonrenewed"; }); });
seedHas("renewal declined by the insured", function (p, r) { return r.renewal_cases.some(function (c) { return c.status === "declined"; }); });
["flat", "short_rate", "pro_rata"].forEach(function (k) {
  seedHas("cancellation, " + k, function (p, r) { return r.transactions.some(function (t) { return t.cancellation && t.cancellation.cancellation_type === k; }); });
});
seedHas("cancellation with a DNOC served", function (p) { return p.history.some(function (h) { return h.type === "Cancellation" && h.meta && h.meta.dnocServedOn; }); });
seedHas("reinstatement with a gap in cover", function (p, r) { return r.transactions.some(function (t) { return t.reinstatement && t.reinstatement.has_lapse; }); });
seedHas("reinstatement with no gap", function (p, r) { return r.transactions.some(function (t) { return t.reinstatement && !t.reinstatement.has_lapse; }); });
seedHas("transfer of named insured", function (p) { return ledger(p, "Transfer"); });
seedHas("premium audit", function (p, r) { return !!txnOf(r, "audit"); });
seedHas("cancellation declined during the notice period", function (p) { return p.status === "Active" && p.history.some(function (h) { return h.type === "Cancellation" && h.status === "Rejected" && h.meta && h.meta.dnocServedOn; }); });
seedHas("value corrected by a second endorsement", function (p) { return p.history.filter(function (h) { return h.type === "Endorsement" && h.status === "Completed"; }).length >= 2; });
seedHas("correction (reissue)", function (p, r) { return !!txnOf(r, "correct"); });
["Rewrite", "Split", "Merge"].forEach(function (k) {
  seedHas(k.toLowerCase() + " linked to its related policy", function (p) { return ledger(p, k, "Completed") && p.relatedPolicies.length > 0; });
});
seedHas("imported rating quote with fees and taxes", function (p, r) { return r.quotes[0].source === "imported" && r.transactions.some(function (t) { return t.charges.length; }); });
seedHas("quote revised before bind", function (p, r) { return r.quotes[0].versions.length >= 2; });
seedHas("bind referred outside authority", function (p, r) { return r.bind_request && r.bind_request.authority_check_result === "referred"; });
seedHas("subjectivity waived", function (p) { return p.binder && p.binder.subjectivities.some(function (s) { return s.waived; }); });
seedHas("post-bind subjectivity", function (p) { return p.binder && p.binder.subjectivities.some(function (s) { return s.stage === "post_bind"; }); });
["open", "satisfied", "waived", "breached"].forEach(function (k) {
  seedHas("policy condition, " + k, function (p, r) { return r.conditions.some(function (c) { return c.status === k; }); });
});
seedHas("open and closed claims", function (p) { return p.claims.some(function (c) { return c.status === "Open"; }) && p.claims.some(function (c) { return c.status !== "Open"; }); });
seedHas("claims in more than one term", function (p) { var t = {}; p.claims.forEach(function (c) { t[c.termNumber] = 1; }); return Object.keys(t).length > 1; });
seedHas("additional insureds and certificate holders", function (p) { return p.parties.additionalInsureds.length && p.parties.certificateHolders.length; });
seedHas("written direct with the carrier, no MGA", function (p) { return p.mga === null && S.isOnPolicyStatus(p.status); });
seedHas("invoice frozen as issued", function (p) { return p.documents.some(function (d) { return d.type === "Invoice" && d.payload && d.payload.frozenAt; }); });

function seedRec(id) { var p = S.getPolicy(id); return { p: p, r: S.policyRecord(p) }; }
var nt = seedRec("POL-2026-08803");
check("a renewal notice is not a renewal: no new term, no renew transaction", nt.p.terms.length === 1 && !txnOf(nt.r, "renew") && nt.p.terms[0].renewalTxnId === null);
check("S.isCompletedRenewal skips the notice", nt.p.history.filter(S.isCompletedRenewal).length === 0 && nt.p.history.some(function (h) { return h.meta && h.meta.renewalNotice; }));
var rs = seedRec("POL-2026-08807");
var rsCancel = rs.r.transactions.find(function (t) { return t.transaction_type === "cancel"; });
check("a declined cancellation is kept as rejected, moves no premium, and the policy stays active", rsCancel && rsCancel.status === "rejected" && rsCancel.written_premium_change === null && S.currentVersion(rs.p).snapshot.status === "Active");
var seedAll = S.getPolicies();
check("no seed transaction is Reversed, and none reverses another", seedAll.every(function (p) { return p.history.every(function (h) { return h.status !== "Reversed" && !(h.meta && (h.meta.reversal || h.meta.rescindsTxnId)); }); }) &&
  seedAll.every(function (p) { return S.policyRecord(p).transactions.every(function (t) { return t.reverses_transaction_id === null; }); }));
var cr = txnOf(seedRec("POL-2026-08808").r, "correct");
check("a correction supersedes the issue transaction and does not reverse it", cr.supersedes_transaction_id && cr.reverses_transaction_id === null);
var sp = seedRec("POL-2026-08811"), spChild = S.getPolicy("POL-2026-08812");
var spTxn = sp.r.transactions.find(function (t) { return t.transaction_reason_code !== "new_business" && t.written_premium_change < 0; });
check("a split takes the child's premium off the parent", spTxn && spTxn.written_premium_change === -spChild.premium, spTxn && spTxn.written_premium_change + " vs " + spChild.premium);
var mg = seedRec("POL-2026-08813"), mgGone = seedRec("POL-2026-08814");
var mgIn = mg.r.transactions.find(function (t) { return t.transaction_type === "endorse"; });
var mgOut = mgGone.r.transactions.find(function (t) { return t.transaction_type === "cancel"; });
check("a merge adds what the absorbed policy gave up", mgIn.written_premium_change === -mgOut.written_premium_change && mgGone.p.status === "Cancelled");
var imp2 = seedRec("POL-2026-08815");
var impInv = imp2.p.documents.find(function (d) { return d.type === "Invoice"; });
check("the seeded import keeps the rating engine's figures: premium is the quote's final premium", imp2.p.premium === imp2.p.quote.quote.finalPremium && S.invoiceFor(imp2.p, impInv).totalPremium === imp2.p.premium);
var noMga = S.getPolicy("POL-2026-08818");
var noMgaSplit = S.commissionSplit(noMga, noMga.premium);
var withMgaSplit = S.commissionSplit(Object.assign({}, noMga, { mga: "Vikas & Co" }), noMga.premium);
check("with no MGA the carrier keeps the MGA's share; the broker is paid the same",
  noMgaSplit.mga === 0 && noMgaSplit.broker === withMgaSplit.broker && Math.abs(noMgaSplit.carrier - (withMgaSplit.carrier + withMgaSplit.mga)) < 1e-6,
  "carrier " + Math.round(noMgaSplit.carrier) + " vs " + Math.round(withMgaSplit.carrier) + " + " + Math.round(withMgaSplit.mga));
var impRem = S.invoiceFor(imp2.p, impInv).remittance;
check("the no-MGA invoice pays no MGA commission", impRem.mgaCommission === 0 && impRem.grossCommission === impRem.brokerCommission);
var bookNoMga = S.bookFinancials([noMga]);
check("book totals pay no MGA revenue on a no-MGA policy", Math.abs(bookNoMga.netCommission) < 1e-6 && bookNoMga.commission > 0);
var twoTerm = S.getPolicy("POL-2026-08819");
var termPaid = S.policyRecord(twoTerm).terms.map(function (t) { return t.limit_buckets[0].paid_against; });
check("each term's limit is eroded only by its own claims", termPaid.length === 2 && termPaid[0] > 0 && termPaid[1] > 0 && termPaid[0] !== termPaid[1], termPaid.join(" / "));
/* The latest version, not the one in force today: a future-dated change is already on the
   policy's premium but only takes effect later. */
var premiumOff = seedBook.filter(function (x) {
  var live = (x.p.versions || []).filter(function (v) { return !v.supersededAt && v.termNumber === x.p.termNumber; })
    .sort(function (a, b) { return a.effectiveFrom < b.effectiveFrom ? -1 : 1; });
  return live.length && live[live.length - 1].snapshot.premium !== x.p.premium;
});
check("every seeded policy's latest version carries its current premium", premiumOff.length === 0, premiumOff.map(function (x) { return x.p.id; }).slice(0, 5).join(", "));

console.log("\n" + (fails ? fails + " FAILURE(S)" : "all ERD-alignment checks passed"));
process.exit(fails ? 1 : 0);
