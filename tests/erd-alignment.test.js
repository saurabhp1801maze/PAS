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
  ["assets/js/icons.js", "data/policies.js", "assets/js/store.js", "assets/js/pas-extensions.js"].forEach(function (f) {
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

console.log("\n" + (fails ? fails + " FAILURE(S)" : "all ERD-alignment checks passed"));
process.exit(fails ? 1 : 0);
