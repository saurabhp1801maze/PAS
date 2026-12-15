/* The PAS schema of the Veridex One L3 v4.25 ERD — Module 10 (Policy
   administration) and Module 27 (Renewal) — on top of the prototype's policy record.
   PAS.policyRecord(p) returns one policy nested the way the ERD nests it; screens read that.

   Two kinds of table live here:

   Recorded when a change is saved. PAS.onPolicyWrite runs on every save (store.js patch and
   pas-extensions' _patchPolicy) and appends to:
     policy_version                      p.versions
     policy_transaction_status_history   p.txnStatusHistory
     policy_transaction_change           p.txnChanges
   policy_condition (p.conditions) is written by its own functions below.
   Policies that existed before this file get the same history rebuilt once from the ledger, by
   feeding the ledger through the same recording code. Rebuilt rows are marked backfilled.

   Derived from data already stored. Every other PAS table (policy_party, policy_line,
   policy_coverage, policy_charge, policy_form, policy_transaction_premium, earned_premium,
   policy_limit_bucket, the cancellation/endorsement/reinstatement/premium-audit subtypes, quote,
   quote_version, quote_line, quote_coverage, quote_charge, quote_condition, bind_request,
   renewal_case, renewal_decision, and the v4.25 additions: coverage risks, condition scopes,
   limit-bucket coverages, charge earning, notice obligations, quote forms and quote coverage
   risks) is a pure function of the stored record, so it can never drift from it.
   PAS.pasRecordTables flattens the same record into ERD tables for the Data model page. */
(function (global) {
  "use strict";
  var PAS = global.PAS;
  var todayISO = PAS.todayISO, addDays = PAS.addDays, daysBetween = PAS.daysBetween, money = PAS.money;

  /* Statuses where the policy exists as a contract. Submitted, Referred, Bound and Declined are
     still quote/bind territory (Module 9), so they have no policy_version. */
  var ON_POLICY = { Active: 1, Cancelled: 1, Expired: 1, "Non-renewed": 1 };
  PAS.isOnPolicyStatus = function (s) { return !!ON_POLICY[s]; };

  var VERSION_FIELDS = ["holder", "producer", "carrier", "mga", "state", "product", "premium", "sumInsured", "status", "termNumber", "effectiveDate", "expirationDate", "additionalInsureds"];

  /* What each kind of change affects downstream — policy_transaction_change's four flags. */
  var IMPACT = {
    premium: { rating: true, uw: false, forms: true, billing: true },
    sumInsured: { rating: true, uw: true, forms: true, billing: false },
    holder: { rating: false, uw: true, forms: true, billing: true },
    producer: { rating: false, uw: false, forms: true, billing: true },
    carrier: { rating: false, uw: true, forms: true, billing: true },
    mga: { rating: false, uw: true, forms: true, billing: true },
    state: { rating: true, uw: true, forms: true, billing: true },
    product: { rating: true, uw: true, forms: true, billing: true },
    status: { rating: false, uw: false, forms: true, billing: true },
    termNumber: { rating: true, uw: true, forms: true, billing: true },
    effectiveDate: { rating: true, uw: false, forms: true, billing: true },
    expirationDate: { rating: true, uw: false, forms: true, billing: true },
    additionalInsureds: { rating: false, uw: false, forms: true, billing: false },
  };

  function clone(x) { return x == null ? x : JSON.parse(JSON.stringify(x)); }
  function num(x) { var n = Number(x); return isFinite(n) ? n : 0; }
  function hashOf(s) {
    var h = 0;
    for (var i = 0; i < s.length; i++) h = ((h << 5) - h + s.charCodeAt(i)) | 0;
    return Math.abs(h).toString(16);
  }
  function snapshotOf(p) {
    return {
      holder: p.holder, producer: p.producer || null, carrier: p.carrier || null, mga: p.mga || null,
      state: p.state || null, product: p.product, premium: num(p.premium), sumInsured: p.sumInsured == null ? null : p.sumInsured,
      status: p.status, termNumber: Number(p.termNumber) || 1, effectiveDate: p.effectiveDate, expirationDate: p.expirationDate,
      additionalInsureds: clone((p.parties && p.parties.additionalInsureds) || []),
    };
  }
  function diffFields(a, b) {
    return VERSION_FIELDS.filter(function (k) { return JSON.stringify(a[k]) !== JSON.stringify(b[k]); });
  }
  function decidedAt(h) {
    return (h.meta && h.meta.lastDecision && h.meta.lastDecision.at) || h.recordedAt || ((h.date || todayISO()) + "T12:00:00.000Z");
  }
  function effectiveOf(h) { return (h && h.meta && h.meta.effectiveDate) || (h && h.date) || todayISO(); }

  /* ================= policy_version =================
     A term's current (not superseded) versions cover the term with no gaps and no overlaps. A
     change effective inside a version splits it; a change effective before later versions (out
     of sequence) supersedes those versions and re-records them with the change applied, so the
     old rows still answer "what did we believe on that date". Superseding only ever sets
     supersededAt on the old row. */
  function nextVersionNo(versions) {
    return versions.reduce(function (m, v) { return Math.max(m, v.versionNo); }, 0) + 1;
  }
  function addVersion(p, versions, spec, at, extra) {
    var no = nextVersionNo(versions);
    var row = Object.assign({
      policyVersionId: p.id + "-V" + no, versionNo: no,
      policyTermId: PAS.termIdOf(p.id, spec.snapshot.termNumber), termNumber: spec.snapshot.termNumber,
      transactionId: spec.transactionId || null,
      effectiveFrom: spec.from, effectiveTo: spec.to,
      recordedAt: at, supersededAt: null,
      snapshot: spec.snapshot, snapshotHash: hashOf(JSON.stringify(spec.snapshot)),
      isOutOfSequence: !!spec.isOutOfSequence, rebasedFromVersionId: spec.rebasedFromVersionId || null,
    }, extra || {});
    versions.push(row);
    return row;
  }

  function recordVersion(p, versions, ev, extra) {
    var after = ev.after, before = ev.before;
    if (!ON_POLICY[after.status]) return;
    var term = after.termNumber, termStart = after.effectiveDate, termEnd = after.expirationDate;
    var current = versions.filter(function (v) { return v.termNumber === term && !v.supersededAt; })
      .sort(function (a, b) { return a.effectiveFrom < b.effectiveFrom ? -1 : 1; });
    var txnId = ev.txn ? ev.txn.id : null;
    if (!current.length) {
      addVersion(p, versions, { snapshot: after, from: termStart, to: termEnd, transactionId: txnId }, ev.at, extra);
      return;
    }
    var diff = before ? diffFields(before, after) : VERSION_FIELDS.slice();
    if (!diff.length) return;
    var premiumDelta = before ? after.premium - before.premium : 0;
    function applied(snap) {
      var s = clone(snap);
      diff.forEach(function (k) { s[k] = k === "premium" ? num(s.premium) + premiumDelta : clone(after[k]); });
      return s;
    }
    var F = ev.effective || todayISO();
    if (F < termStart) F = termStart;
    if (F >= termEnd) F = addDays(termEnd, -1);
    var covering = current.find(function (v) { return v.effectiveFrom <= F && F < v.effectiveTo; }) || current[current.length - 1];
    var later = current.filter(function (v) { return v.effectiveFrom > F; });
    var oos = later.length > 0;
    covering.supersededAt = ev.at;
    if (covering.effectiveFrom < F) {
      addVersion(p, versions, { snapshot: covering.snapshot, from: covering.effectiveFrom, to: F, transactionId: covering.transactionId, rebasedFromVersionId: covering.policyVersionId }, ev.at, extra);
    }
    addVersion(p, versions, { snapshot: applied(covering.snapshot), from: F, to: later.length ? later[0].effectiveFrom : covering.effectiveTo, transactionId: txnId, isOutOfSequence: oos }, ev.at, extra);
    later.forEach(function (v) {
      v.supersededAt = ev.at;
      addVersion(p, versions, { snapshot: applied(v.snapshot), from: v.effectiveFrom, to: v.effectiveTo, transactionId: v.transactionId, rebasedFromVersionId: v.policyVersionId }, ev.at, extra);
    });
  }

  /* ================= policy_transaction_status_history ================= */
  function recordStatusChanges(rows, beforeHistory, afterHistory, at, extra) {
    var prior = {};
    (beforeHistory || []).forEach(function (h) { prior[h.id] = h.status; });
    (afterHistory || []).forEach(function (h) {
      var from = Object.prototype.hasOwnProperty.call(prior, h.id) ? prior[h.id] : null;
      if (from === h.status) return;
      var n = rows.filter(function (r) { return r.transactionId === h.id; }).length + 1;
      rows.push(Object.assign({
        statusHistoryId: h.id + "-S" + n, transactionId: h.id, fromStatus: from, toStatus: h.status,
        changedAt: at, changedBy: h.approvedBy || h.user || PAS.actorName(),
        reason: (h.meta && h.meta.lastDecision && h.meta.lastDecision.comment) || null,
      }, extra || {}));
    });
  }

  /* ================= policy_transaction_change ================= */
  function recordChanges(p, rows, before, after, txn, at, extra) {
    if (!before) return;
    diffFields(before, after).forEach(function (k) {
      var n = rows.length + 1;
      var imp = IMPACT[k];
      rows.push(Object.assign({
        changeId: p.id + "-CH" + n, transactionId: txn ? txn.id : null,
        entityType: "policy", entityId: p.id, changeType: "modify", fieldPath: k,
        oldValue: clone(before[k]), newValue: clone(after[k]),
        ratingImpact: imp.rating, uwImpact: imp.uw, formsImpact: imp.forms, billingImpact: imp.billing,
        recordedAt: at,
      }, extra || {}));
    });
  }

  /* The ledger row a save was about: the newest row added or moved to a new status. */
  function causingTxn(beforeHistory, afterHistory) {
    var prior = {};
    (beforeHistory || []).forEach(function (h) { prior[h.id] = h.status; });
    var touched = (afterHistory || []).filter(function (h) { return prior[h.id] !== h.status; });
    return touched.length ? touched[touched.length - 1] : null;
  }

  /* ================= the write hook ================= */
  PAS.onPolicyWrite = function (before, after) {
    try {
      var at = new Date().toISOString();
      var base = before ? PAS.ensurePolicyStructure(clone(before)) : null;
      var next = Object.assign({}, after);
      var versions = clone(base ? base.versions : (after.versions || [])) || [];
      var statusRows = clone(base ? base.txnStatusHistory : (after.txnStatusHistory || [])) || [];
      var changeRows = clone(base ? base.txnChanges : (after.txnChanges || [])) || [];
      var beforeSnap = base ? snapshotOf(base) : null;
      var afterSnap = snapshotOf(after);
      var txn = causingTxn(base && base.history, after.history);
      recordStatusChanges(statusRows, base ? base.history : [], after.history, at);
      recordChanges(after, changeRows, beforeSnap, afterSnap, txn, at);
      var effective = txn ? effectiveOf(txn) : todayISO();
      if (beforeSnap && beforeSnap.termNumber !== afterSnap.termNumber) effective = afterSnap.effectiveDate;
      recordVersion(after, versions, { before: beforeSnap && ON_POLICY[beforeSnap.status] ? beforeSnap : null, after: afterSnap, txn: txn, at: at, effective: effective });
      next.versions = versions;
      next.txnStatusHistory = statusRows;
      next.txnChanges = changeRows;
      if (!next.conditions) next.conditions = (base && base.conditions) || [];
      return next;
    } catch (e) {
      if (global.console) global.console.error("PAS.onPolicyWrite failed; saving without ERD history", e);
      return after;
    }
  };

  /* ================= backfill from the ledger =================
     Used once per policy that has no recorded history yet (seed data, or policies created before
     this file). Rebuilds the live term from its term-start state by replaying the completed
     ledger rows that change the policy, in the order they were decided, through the same
     recordVersion/recordChanges code a live save uses. Earlier terms get one version each from
     their term row. */
  var EFFECTS = {
    Endorsement: function (s, h) { s.premium = num(s.premium) + num(h.meta && h.meta.premiumImpact); },
    Audit: function (s, h) { s.premium = num(s.premium) + num(h.meta && h.meta.premiumDelta); },
    Split: function (s, h) { s.premium = num(s.premium) + num(h.meta && h.meta.premiumDelta); },
    Merge: function (s, h) { s.premium = num(s.premium) + num(h.meta && h.meta.premiumDelta); },
    Transfer: function (s, h) { if (h.meta && h.meta.newHolder) s.holder = h.meta.newHolder; },
    Cancellation: function (s, h) {
      /* A Modular cancellation ends only some modules: the policy stays active at a lower premium. */
      if (h && h.meta && h.meta.cancelType === "Modular") s.premium = num(s.premium) - num(h.meta.cancelledPremium);
      else s.status = "Cancelled";
    },
    Reinstatement: function (s) { s.status = "Active"; },
  };
  function effectFor(h) {
    if (h.status !== "Completed") return null;
    return EFFECTS[h.type] || null;
  }
  function undo(s, h) {
    if (h.type === "Endorsement") s.premium -= num(h.meta && h.meta.premiumImpact);
    if (h.type === "Audit" || h.type === "Split" || h.type === "Merge") s.premium -= num(h.meta && h.meta.premiumDelta);
    if (h.type === "Transfer" && h.meta && h.meta.previousHolder) s.holder = h.meta.previousHolder;
  }

  function backfill(p) {
    var mark = { backfilled: true };
    var versions = [], statusRows = [], changeRows = [];

    /* Status history: rows that were decided began Pending; everything else began in its
       current status when it was recorded. */
    (p.history || []).forEach(function (h) {
      var decisions = (h.meta && h.meta.decisionHistory) || [];
      var decided = decisions.length || h.approvedBy;
      var first = decided ? "Pending" : h.status;
      statusRows.push({ statusHistoryId: h.id + "-S1", transactionId: h.id, fromStatus: null, toStatus: first, changedAt: h.recordedAt || (h.date + "T12:00:00.000Z"), changedBy: h.user || null, reason: null, backfilled: true });
      if (decided && h.status !== "Pending") {
        statusRows.push({ statusHistoryId: h.id + "-S2", transactionId: h.id, fromStatus: "Pending", toStatus: h.status, changedAt: decidedAt(h), changedBy: h.approvedBy || h.user || null, reason: (h.meta && h.meta.lastDecision && h.meta.lastDecision.comment) || null, backfilled: true });
      }
    });

    var issuedOnce = (p.history || []).some(function (h) { return h.type === "Issuance" && h.status !== "Rejected"; });
    if (ON_POLICY[p.status] || issuedOnce) {
      var terms = p.terms || [];
      var live = terms[terms.length - 1];
      terms.slice(0, -1).forEach(function (t) {
        var snap = Object.assign(snapshotOf(p), { premium: t.premium == null ? null : t.premium, status: "Active", termNumber: t.termNumber, effectiveDate: t.effectiveDate, expirationDate: t.expirationDate });
        addVersion(p, versions, { snapshot: snap, from: t.effectiveDate, to: t.expirationDate, transactionId: t.renewalTxnId || null }, t.createdAt ? (t.createdAt + "T12:00:00.000Z") : (t.effectiveDate + "T12:00:00.000Z"), mark);
      });

      var current = snapshotOf(p);
      var inTerm = live ? PAS.txnsInTerm(p, live).filter(function (h) { return effectFor(h); })
        .sort(function (a, b) { return decidedAt(a) < decidedAt(b) ? -1 : 1; }) : [];
      var start = clone(current);
      start.status = "Active";
      inTerm.slice().reverse().forEach(function (h) { undo(start, h); });
      function replay(seed) {
        var s = clone(seed);
        inTerm.forEach(function (h) { effectFor(h)(s, h); });
        return s;
      }
      var end = replay(start);
      if (end.premium !== current.premium) start.premium += current.premium - end.premium;
      var touched = {};
      inTerm.forEach(function (h) { if (h.type === "Transfer") touched.holder = true; });
      VERSION_FIELDS.forEach(function (k) { if (k !== "premium" && k !== "status" && !(touched[k]) && JSON.stringify(start[k]) !== JSON.stringify(current[k])) start[k] = clone(current[k]); });

      var opener = (p.history || []).filter(function (h) {
        return live && ((live.renewalTxnId && h.id === live.renewalTxnId) || (!live.renewalTxnId && h.type === "Issuance"));
      })[0];
      var openedAt = opener ? decidedAt(opener) : ((live ? live.effectiveDate : p.effectiveDate) + "T12:00:00.000Z");
      recordVersion(p, versions, { before: null, after: start, txn: opener || null, at: openedAt, effective: start.effectiveDate }, mark);
      var state = start;
      inTerm.forEach(function (h) {
        var nextState = clone(state);
        effectFor(h)(nextState, h);
        var at = decidedAt(h);
        recordChanges(p, changeRows, state, nextState, h, at, mark);
        recordVersion(p, versions, { before: state, after: nextState, txn: h, at: at, effective: effectiveOf(h) }, mark);
        state = nextState;
      });
    }
    p.versions = versions;
    p.txnStatusHistory = statusRows;
    p.txnChanges = changeRows;
  }

  /* Most issued policies carry one to three conditions in a real book: a document to send, a
     risk improvement or a warranty. The seed gives each issued policy a repeatable set (the same
     policy always gets the same one) at every stage: open, satisfied, waived and breached. */
  var SEED_CONDITIONS = [
    ["document_requirement", "Signed proposal form copy", "none"],
    ["document_requirement", "Updated schedule of values", "endorsement"],
    ["document_requirement", "Proof of prior insurance", "none"],
    ["document_requirement", "Latest financial statements", "surcharge"],
    ["document_requirement", "Payroll declaration for the last year", "surcharge"],
    ["risk_improvement", "Install a monitored fire alarm", "cancellation_review"],
    ["risk_improvement", "Complete roof inspection and repairs", "endorsement"],
    ["risk_improvement", "Driver safety training records", "surcharge"],
    ["risk_improvement", "Upgrade premises security", "none"],
    ["warranty", "Sprinkler system tested and maintained every year", "cancellation_review"],
    ["warranty", "Vehicles garaged overnight", "surcharge"],
    ["warranty", "Maintenance log kept and shown on request", "none"],
    ["other", "Broker to confirm the declared turnover", "none"],
  ];
  function seedConditions(p) {
    if (!ON_POLICY[p.status] || !p.effectiveDate) return [];
    var h = parseInt(hashOf(p.id), 16) || 0;
    if (h % 100 < 12) return [];
    var count = 1 + (h >> 3) % 3, today = PAS.todayISO(), out = [], used = {};
    for (var i = 0; i < count; i++) {
      var k = ((h >> (i + 2)) + i * 5) % SEED_CONDITIONS.length;
      while (used[k]) k = (k + 1) % SEED_CONDITIONS.length;
      used[k] = 1;
      var t = SEED_CONDITIONS[k], r = ((h >> (i * 3 + 1)) % 100);
      var due = PAS.addDays(p.effectiveDate, [30, 45, 60, 90][(h + i) % 4]);
      var row = PAS.newConditionRow(p, i + 1, { conditionType: t[0], text: t[1], dueDate: due, consequence: t[2] });
      row.createdAt = p.effectiveDate + "T09:30:00.000Z"; row.createdBy = "System";
      var closedOn = PAS.addDays(due, -((h >> i) % 12) - 2);
      if (closedOn > today) closedOn = today;
      var pastDue = due < today, dead = p.status !== "Active";
      if (dead || (pastDue && r < 62) || (!pastDue && r < 18)) {
        row.status = "satisfied"; row.evidence = "Received from the broker and checked: " + t[1].toLowerCase();
        row.verifiedBy = ["R. Alvarez", "M. Chen", "S. Patel"][(h + i) % 3]; row.satisfiedAt = closedOn + "T11:00:00.000Z";
      } else if (pastDue && r < 74) {
        row.status = "waived"; row.waivedBy = "Underwriting manager"; row.waivedAt = closedOn + "T15:00:00.000Z";
        row.waiverReason = "Insured gave an acceptable alternative; the underwriter agreed to waive."; row.approvalRequestId = "APR-" + row.policyConditionId;
      } else if (pastDue && r < 79) {
        row.status = "breached"; row.evidence = "Not provided after reminders"; row.verifiedBy = "R. Alvarez";
      }
      out.push(row);
    }
    return out;
  }

  /* Read path: every policy carries the recorded tables. */
  var _ensure = PAS.ensurePolicyStructure;
  PAS.ensurePolicyStructure = function (p) {
    _ensure(p);
    if (!p.versions || !p.txnStatusHistory || !p.txnChanges) backfill(p);
    if (!p.conditions) p.conditions = seedConditions(p);
    return p;
  };

  /* ================= bitemporal lookup =================
     versionAt(p, onDate) — the version in force on a date, as the record stands now.
     versionAt(p, onDate, knownOn) — the same question answered with only what had been recorded
     by the end of knownOn (a date, or an exact ISO timestamp): what the system said before a later
     out-of-sequence correction. */
  PAS.versionAt = function (p, onDate, knownOn) {
    var cutoff = !knownOn ? null : (String(knownOn).length > 10 ? String(knownOn) : knownOn + "T23:59:59.999Z");
    var hits = (p.versions || []).filter(function (v) {
      if (!(v.effectiveFrom <= onDate && onDate < v.effectiveTo)) return false;
      if (!cutoff) return !v.supersededAt;
      return v.recordedAt <= cutoff && (!v.supersededAt || v.supersededAt > cutoff);
    });
    hits.sort(function (a, b) { return a.recordedAt < b.recordedAt ? 1 : -1; });
    return hits[0] || null;
  };

  /* ================= parties (party / policy_party) =================
     One party per real name across the whole book, so the same insured or broker on two
     policies is the same party_id. The id is a hash of the normalised name, stable across reads. */
  function partyIdOf(name) { return name ? "PTY-" + hashOf(String(name).trim().toLowerCase()) : null; }
  PAS.partyIdOf = partyIdOf;

  var ROLE_FIELDS = [["holder", "named_insured"], ["producer", "producer"], ["carrier", "carrier"], ["mga", "mga"]];
  function partiesOfSnapshot(snap) {
    var out = [];
    ROLE_FIELDS.forEach(function (rf) {
      var name = snap[rf[0]];
      if (name && name !== "Direct") out.push({ role: rf[1], name: name });
    });
    (snap.additionalInsureds || []).forEach(function (a) {
      var name = typeof a === "string" ? a : (a && a.name);
      if (name) out.push({ role: "additional_insured", name: name });
    });
    return out;
  }

  PAS.partyRegistry = function (policies) {
    var byId = {};
    (policies || PAS.getPolicies()).forEach(function (p) {
      partiesOfSnapshot(snapshotOf(p)).forEach(function (pt) {
        var id = partyIdOf(pt.name);
        var row = byId[id] || (byId[id] = { partyId: id, displayName: pt.name, roles: [], policyIds: [] });
        if (row.roles.indexOf(pt.role) === -1) row.roles.push(pt.role);
        if (row.policyIds.indexOf(p.id) === -1) row.policyIds.push(p.id);
      });
    });
    return Object.keys(byId).map(function (k) { return byId[k]; })
      .sort(function (a, b) { return b.policyIds.length - a.policyIds.length || (a.displayName < b.displayName ? -1 : 1); });
  };

  /* ================= policy_condition =================
     Post-bind conditions on a term: a risk improvement or document due after the policy is
     bound, tracked to satisfied, waived or breached. A waiver needs a reason and records who
     waived it and when, as in the ERD. */
  var CONDITION_TYPES = ["document_requirement", "risk_improvement", "warranty", "other"];
  var CONSEQUENCES = ["none", "surcharge", "endorsement", "cancellation_review"];
  PAS.CONDITION_TYPES = CONDITION_TYPES;
  PAS.CONDITION_CONSEQUENCES = CONSEQUENCES;

  function patchCondition(policyId, conditionId, fn, action) {
    var err = null;
    var updated = PAS._patchPolicy(policyId, function (p) {
      var conds = (p.conditions || []).map(function (c) {
        if (c.policyConditionId !== conditionId) return c;
        var res = fn(Object.assign({}, c));
        if (typeof res === "string") { err = res; return c; }
        return res;
      });
      return Object.assign({}, p, { conditions: conds });
    });
    if (err) return { ok: false, error: err };
    PAS.appendAuditLog({ action: action, policyId: policyId, detail: conditionId });
    return { ok: true, policy: updated };
  }

  /* One policy_condition row. Used here and by store.js when post-bind subjectivities are carried
     onto the policy at issue, so both produce the same shape. */
  PAS.newConditionRow = function (p, n, spec) {
    return {
      policyConditionId: p.id + "-C" + n, policyTermId: PAS.termIdOf(p.id, p.termNumber),
      sourceQuoteConditionId: spec.sourceQuoteConditionId || null,
      conditionType: CONDITION_TYPES.indexOf(spec.conditionType) !== -1 ? spec.conditionType : "other",
      conditionText: String(spec.text).trim(), dueDate: spec.dueDate,
      consequence: CONSEQUENCES.indexOf(spec.consequence) !== -1 ? spec.consequence : "none",
      evidence: null, evidenceEntityType: null, evidenceEntityId: null, approvalRequestId: null, verifiedBy: null, satisfiedAt: null,
      waivedBy: null, waivedAt: null, waiverReason: null,
      status: "open", createdAt: new Date().toISOString(), createdBy: PAS.actorName(),
    };
  };

  PAS.addPolicyCondition = function (policyId, spec) {
    spec = spec || {};
    var text = String(spec.text || "").trim();
    if (!text) return { ok: false, error: "Describe the condition." };
    if (!spec.dueDate) return { ok: false, error: "Give a due date." };
    var p0 = PAS.getPolicy(policyId);
    if (!p0 || !ON_POLICY[p0.status]) return { ok: false, error: "Conditions can only be added to an issued policy." };
    var updated = PAS._patchPolicy(policyId, function (p) {
      var conds = (p.conditions || []).slice();
      conds.push(PAS.newConditionRow(p, conds.length + 1, Object.assign({}, spec, { text: text })));
      return Object.assign({}, p, { conditions: conds });
    });
    PAS.appendAuditLog({ action: "condition.add", policyId: policyId, detail: text });
    return { ok: true, policy: updated };
  };
  /* documentId, when given, is the policy document that proves it (evidence_entity_type/id). */
  PAS.satisfyPolicyCondition = function (policyId, conditionId, evidence, documentId) {
    return patchCondition(policyId, conditionId, function (c) {
      if (c.status !== "open") return "Only an open condition can be satisfied.";
      if (!String(evidence || "").trim()) return "Say what evidence satisfies it.";
      return Object.assign(c, { status: "satisfied", evidence: String(evidence).trim(), evidenceEntityType: documentId ? "document" : null, evidenceEntityId: documentId || null, verifiedBy: PAS.actorName(), satisfiedAt: new Date().toISOString() });
    }, "condition.satisfy");
  };
  PAS.waivePolicyCondition = function (policyId, conditionId, reason) {
    return patchCondition(policyId, conditionId, function (c) {
      if (c.status !== "open") return "Only an open condition can be waived.";
      if (!String(reason || "").trim()) return "Give a reason for the waiver.";
      return Object.assign(c, { status: "waived", waivedBy: PAS.actorName(), waivedAt: new Date().toISOString(), waiverReason: String(reason).trim(), approvalRequestId: "APR-" + c.policyConditionId });
    }, "condition.waive");
  };
  PAS.breachPolicyCondition = function (policyId, conditionId, note) {
    return patchCondition(policyId, conditionId, function (c) {
      if (c.status !== "open") return "Only an open condition can be marked breached.";
      if (!String(note || "").trim()) return "Say what was breached.";
      return Object.assign(c, { status: "breached", evidence: String(note).trim(), verifiedBy: PAS.actorName() });
    }, "condition.breach");
  };

  /* ================= policy_transaction =================
     The prototype's ledger mixes policy transactions with workflow (submission, underwriting,
     bind, servicing). Only the policy ones map to policy_transaction; the rest belong to other
     ERD tables (bind -> bind_request, servicing -> none). */
  function erdTxnType(p, h) {
    switch (h.type) {
      case "Issuance": return "new";
      case "Renewal": return PAS.isCompletedRenewal(h) ? "renew" : null;
      case "Endorsement": case "Transfer": case "Split": case "Merge": return "endorse";
      case "Cancellation": case "Lapse": case "Rewrite": return "cancel";
      case "Reinstatement": return "reinstate";
      case "Audit": return "audit";
      case "Reissue": return "correct";
      default: return null;
    }
  }
  function reasonCode(h) {
    var m = h.meta || {};
    switch (h.type) {
      case "Issuance": return "new_business";
      case "Renewal": return "renewal";
      case "Endorsement": return m.changeType || "endorsement";
      case "Transfer": return m.reason || "change_of_named_insured";
      case "Cancellation": return m.reason || m.cancelType || "cancellation";
      case "Reinstatement": return m.reason || "reinstatement";
      case "Audit": return m.auditType || "premium_audit";
      default: return m.reason || h.type.toLowerCase();
    }
  }
  function termOfTxn(p, h) {
    if (h.termNumber) return h.termNumber;
    var d = h.date || String(h.recordedAt || "").slice(0, 10);
    var t = PAS.termOnDate(p, d);
    return t ? t.termNumber : p.termNumber;
  }

  PAS.policyTransactions = function (p) {
    var quoteVersionId = quoteIds(p).versionId;
    var bindId = bindRequestId(p);
    return (p.history || []).map(function (h) {
      var type = erdTxnType(p, h);
      if (!type) return null;
      var version = (p.versions || []).find(function (v) { return v.transactionId === h.id && v.isOutOfSequence; });
      return {
        policyTransactionId: h.id, policyTermId: PAS.termIdOf(p.id, termOfTxn(p, h)), seq: h.seq,
        transactionType: type, transactionReasonCode: reasonCode(h),
        effectiveDate: effectiveOf(h), transactionDate: String(decidedAt(h)).slice(0, 10), status: h.status,
        isOutOfSequence: !!((h.meta && h.meta.outOfSequence) || version),
        /* Nothing in the prototype is ever reversed: a completed transaction is final. */
        reversesTransactionId: null,
        supersedesTransactionId: h.type === "Reissue" || h.type === "Rewrite" ? ((h.meta && h.meta.targetTxnId) || null) : null,
        bindRequestId: type === "new" ? bindId : null,
        sourceQuoteVersionId: type === "new" ? quoteVersionId : null,
      };
    }).filter(Boolean);
  };

  /* ================= Module 9: quote, bind ================= */
  function quoteRevisions(p) {
    return (p.history || []).filter(function (h) { return h.meta && h.meta.quoteRevision; })
      .sort(function (a, b) { return a.seq - b.seq; });
  }
  function quoteIds(p) {
    var iqm = p.quote && p.quote.issuedQuoteMeta;
    var quoteNo = (iqm && iqm.quoteNumber) || ("Q-" + String(p.id).replace(/^(POL|SUB)-/, ""));
    var latest = quoteRevisions(p).length + 1;
    return { quoteId: "QTE-" + p.id, quoteNo: quoteNo, versionId: "QTE-" + p.id + "-V" + latest, firstVersionId: "QTE-" + p.id + "-V1" };
  }
  function bindRequestId(p) { return (p.binder || ON_POLICY[p.status]) ? "BRQ-" + p.id : null; }

  function chargesOf(p) {
    var q = (p.quote && p.quote.quote) || {};
    var out = [];
    (q.fees || []).forEach(function (f) {
      var n = String(f.name || "").toLowerCase();
      var type = /mga/.test(n) ? "mga_fee" : /inspect/.test(n) ? "inspection" : /stamp/.test(n) ? "stamping" : /policy/.test(n) ? "policy_fee" : "fee";
      out.push({ name: f.name, chargeType: type, amount: num(f.amt), payableTo: type === "mga_fee" ? (p.mga || "MGA") : (p.carrier || "Carrier"), isRefundable: type !== "policy_fee" && type !== "inspection" });
    });
    var itemized = (p.quote && ((p.quote.rating_engine_breakdown && p.quote.rating_engine_breakdown.itemized_taxes) || p.quote.itemized_taxes)) || null;
    if (itemized && itemized.length) {
      itemized.forEach(function (t) { out.push({ name: t.name, chargeType: "state_tax", amount: num(t.amount), payableTo: "State of " + (p.state || q.state || "—"), isRefundable: true }); });
    } else {
      if (q.tax != null) out.push({ name: "Premium tax", chargeType: "state_tax", amount: num(q.tax), payableTo: "State of " + (p.state || q.state || "—"), isRefundable: true });
      if (q.countyTax != null && q.countyName) out.push({ name: q.countyName + " county tax", chargeType: "county_tax", amount: num(q.countyTax), payableTo: q.countyName + " County", isRefundable: true });
    }
    return out;
  }

  function firstTermPremium(p) {
    var v1 = (p.versions || []).filter(function (v) { return v.termNumber === 1; })
      .sort(function (a, b) { return a.versionNo - b.versionNo; })[0];
    if (v1 && v1.snapshot.premium != null) return v1.snapshot.premium;
    var t1 = (p.terms || [])[0];
    return t1 && t1.premium != null ? t1.premium : p.premium;
  }

  /* ================= the policy record, shaped as the Veridex One L3 v4.25 ERD =================
     PAS.policyRecord(p) returns one policy as the ERD nests it: the policy header, its terms,
     each term's versions, and on each version its parties, lines, coverages, the risks each
     coverage insures and its forms; the transactions with their subtype detail, premium,
     charges, changes, status history and notices; earned premium; conditions; limits; the quote
     it was bound from; and its renewal cases.

     Every key that is a column in the ERD carries the ERD column name. Keys ending in _name, and
     a few others noted inline, are the resolved names screens need and are not columns. Values
     are raw (numbers, booleans, ISO dates, codes); screens format them.

     Ownership (v4.25): every business row carries tenant_id and org_id. The prototype is one
     tenant; the org is the MGA administering the business, or the carrier when it is direct.

     Nothing here is stored separately. It is built from the policy record and the recorded
     history above, so it cannot disagree with them. Where the prototype holds no data for a
     column the value is null, never invented. */
  var TENANT_ID = "TEN-SOUTHLAKE";
  PAS.ERD_VERSION = "4.25";
  var RISK_NAMES = { "Home Owners": "Insured home", "Commercial Property": "Insured premises", "Marine Cargo": "Cargo shipments" };

  function slug(s) { return String(s == null ? "" : s).trim().toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, ""); }
  function idOf(prefix, s) { return s ? prefix + "-" + hashOf(String(s).trim().toLowerCase()) : null; }
  function stamp(ts) { return ts == null ? null : String(ts); }
  function dayOf(ts) { return ts == null ? null : String(ts).slice(0, 10); }
  function parseAmount(v) {
    if (typeof v === "number") return v;
    var s = String(v == null ? "" : v).replace(/[^0-9.]/g, "");
    return s ? Number(s) : null;
  }
  /* Splits a whole amount into n parts that add back exactly; the last part takes the remainder. */
  function splitAmount(total, n) {
    var out = [], running = 0;
    for (var i = 0; i < n; i++) {
      var part = i === n - 1 ? total - running : Math.round(total / n);
      running += part;
      out.push(part);
    }
    return out;
  }
  function monthsBetween(from, to) {
    var out = [];
    var d = from.slice(0, 7);
    while (d <= to.slice(0, 7)) {
      out.push(d);
      var y = Number(d.slice(0, 4)), m = Number(d.slice(5, 7)) + 1;
      if (m > 12) { m = 1; y++; }
      d = y + "-" + (m < 10 ? "0" : "") + m;
    }
    return out;
  }
  function monthEnd(ym) {
    var y = Number(ym.slice(0, 4)), m = Number(ym.slice(5, 7)) + 1;
    if (m > 12) { m = 1; y++; }
    return addDays(y + "-" + (m < 10 ? "0" : "") + m + "-01", -1);
  }

  function ownershipOf(p) {
    var org = p.mga ? idOf("ORG", p.mga) : (idOf("ORG", p.carrier) || "ORG-SOUTHLAKE");
    return { tenant_id: TENANT_ID, org_id: org };
  }
  function own(o, row) { return Object.assign({ tenant_id: o.tenant_id, org_id: o.org_id }, row); }

  /* The things the policy insures. An auto policy insures its vehicles (a fleet's vehicles sit on
     one vehicle schedule); every other product insures one risk object. */
  function riskObjectsOf(p) {
    var fleet = PAS.vehicleFleetFor(p);
    if (fleet) {
      return {
        schedule: fleet.isFleet ? { risk_schedule_id: p.id + "-SCH1", risk_schedule_name: "Vehicle schedule" } : null,
        objects: fleet.vehicles.map(function (v, i) { return { risk_object_id: p.id + "-RO" + (i + 1), risk_object_name: v.unit + ", " + v.year + " " + v.make + " " + v.model }; }),
      };
    }
    return { schedule: null, objects: [{ risk_object_id: p.id + "-RO1", risk_object_name: RISK_NAMES[p.product] || (p.product + " risk") }] };
  }

  function productIds(p) {
    var q = (p.quote && p.quote.quote) || {};
    var iqm = (p.quote && p.quote.issuedQuoteMeta) || {};
    var lob = q.lob || p.product;
    return {
      lob: lob, lob_code: slug(lob), product_component_id: "PCM-" + slug(lob),
      product_version_id: "PRV-" + slug(p.product) + "-" + slug(q.ratingVersion || "v1"),
      product_release_id: "REL-" + slug(p.product) + "-" + slug(q.ratingVersion || "v1"),
      program_version_id: iqm.product ? "PGV-" + slug(iqm.product) : null,
      program_name: iqm.product || null,
    };
  }

  /* A coverage's limits and deductibles as the rating source states them. The seed book only has
     an aggregate sum insured for the whole policy, which lives on the limit bucket, not here. */
  function coverageJson(src) {
    if (!src) return { limit_json: null, deductible_json: null, terms_json: null };
    return {
      limit_json: src.limit != null ? { limit: src.limit } : null,
      deductible_json: src.deductible != null ? { deductible: src.deductible } : null,
      terms_json: src.factors && src.factors.length ? { rating_factors: src.factors } : null,
    };
  }

  /* Lines, coverages and the risks each coverage insures, for a given annual premium. */
  function coverLines(p, o, owner, premium, idPrefix, risks, kind, status) {
    var ids = productIds(p);
    var view = Object.assign({}, p, { premium: premium == null ? 0 : premium });
    var quoteCovs = (p.quote && p.quote.coverages) || [];
    var covs = PAS.coverageBreakdown(view).map(function (c, i) {
      var covId = idPrefix + "-COV" + (i + 1);
      var shares = splitAmount(c.premium, risks.objects.length);
      var row = Object.assign({
        coverage_name: c.name, product_coverage_id: "PCV-" + slug(c.name), annual_premium: c.premium, currency: "USD", status: status || "active",
      }, coverageJson(quoteCovs.find(function (q) { return q.name === c.name; })));
      row.risks = risks.objects.map(function (r, j) {
        return own(o, {
          id: covId + "-R" + (j + 1), coverage_id: covId, risk_object_id: r.risk_object_id, risk_schedule_id: null,
          risk_object_name: r.risk_object_name, object_premium: shares[j], currency: "USD",
        });
      });
      row.id = covId;
      return row;
    });
    var lineId = idPrefix + "-L1";
    covs.forEach(function (c) { c.line_id = lineId; c.owner_id = owner; });
    return [{
      id: lineId, owner_id: owner, product_component_id: ids.product_component_id, lob_code: ids.lob_code, lob_name: ids.lob,
      annual_premium: premium, currency: "USD", status: status || "active", coverages: covs,
    }];
  }

  /* Renames the generic keys coverLines uses to the ERD names of the policy or quote side. */
  function asPolicyLines(lines, o) {
    return lines.map(function (l) {
      return own(o, {
        policy_line_id: l.id, policy_version_id: l.owner_id, product_component_id: l.product_component_id, lob_code: l.lob_code, lob_name: l.lob_name,
        annual_premium: l.annual_premium, currency: l.currency, status: l.status,
        coverages: l.coverages.map(function (c) {
          return own(o, {
            policy_coverage_id: c.id, policy_version_id: c.owner_id, policy_line_id: c.line_id, product_coverage_id: c.product_coverage_id, coverage_name: c.coverage_name,
            limit_json: c.limit_json, deductible_json: c.deductible_json, terms_json: c.terms_json, annual_premium: c.annual_premium, currency: c.currency, status: c.status,
            risks: c.risks.map(function (r) {
              return { tenant_id: r.tenant_id, org_id: r.org_id, policy_coverage_risk_id: r.id, policy_coverage_id: c.id, risk_object_id: r.risk_object_id, risk_schedule_id: r.risk_schedule_id, risk_object_name: r.risk_object_name, object_premium: r.object_premium };
            }),
          });
        }),
      });
    });
  }
  function asQuoteLines(lines, o) {
    return lines.map(function (l) {
      return own(o, {
        quote_line_id: l.id, quote_version_id: l.owner_id, product_component_id: l.product_component_id, lob_code: l.lob_code, lob_name: l.lob_name,
        line_premium: l.annual_premium, currency: l.currency,
        coverages: l.coverages.map(function (c) {
          return own(o, {
            quote_coverage_id: c.id, quote_line_id: c.line_id, product_coverage_id: c.product_coverage_id, coverage_name: c.coverage_name,
            limit_json: c.limit_json, deductible_json: c.deductible_json, terms_json: c.terms_json, premium: c.annual_premium, currency: c.currency,
            risks: c.risks.map(function (r) {
              return { tenant_id: r.tenant_id, org_id: r.org_id, quote_coverage_risk_id: r.id, quote_coverage_id: c.id, risk_object_id: r.risk_object_id, risk_schedule_id: r.risk_schedule_id, risk_object_name: r.risk_object_name, object_premium: r.object_premium, currency: r.currency };
            }),
          });
        }),
      });
    });
  }

  var PARTY_ENTITY = { holder: "policy_party", producer: "policy_party", carrier: "policy_party", mga: "policy_party", additionalInsureds: "policy_party", premium: "policy_line", sumInsured: "policy_limit_bucket" };

  /* ================= policy_additional_interest and policy_filing_action =================
     The seed book states neither, so a fixed, repeatable share of policies is given sample ones:
     lenders on property, home and auto risks; an SR-22 on some auto policies; a surplus lines
     filing on every non-admitted policy. */
  function sampleNo(id) { var n = 0, s = String(id); for (var i = 0; i < s.length; i++) n = (n * 31 + s.charCodeAt(i)) % 100003; return n; }
  var LENDERS = {
    "Commercial Property": ["lender_loss_payable", "Harbor Commercial Bank"],
    "Home Owners": ["mortgagee", "First Lakes Mortgage"],
    "Comprehensive Auto": ["lienholder", "Crossroads Auto Finance"],
  };
  function interestsFor(p, o, v, risks) {
    var lender = LENDERS[p.product], n = sampleNo(p.id);
    if (!lender || n % 3 !== 0) return [];
    return [own(o, {
      additional_interest_id: v.policy_version_id + "-AI1", policy_version_id: v.policy_version_id, party_id: partyIdOf(lender[1]), party_name: lender[1],
      interest_type: lender[0], risk_object_id: risks.objects[0].risk_object_id, loan_reference: "LN-" + (100000 + n), notice_required: true,
      notice_days: lender[0] === "lienholder" ? 10 : 30, form_version_id: "FRM-" + slug(lender[0]) + "-1",
      effective_from: v.effective_from, effective_to: v.effective_to,
    })];
  }
  function filingKindOf(p) {
    if (p.product === "Comprehensive Auto" && sampleNo(p.id) % 4 === 0) return "SR-22 financial responsibility";
    return p.marketType === "Non-admitted" ? "Surplus lines filing" : null;
  }
  /* What a cancellation, reinstatement, endorsement or non-renewal owes the filing already on
     record. status is the ledger status of the thing that caused it. */
  function filingAction(p, o, kind, spec) {
    var done = spec.status === "Completed", dropped = spec.status === "Rejected";
    var accepted = done && addDays(spec.decidedOn, 14) <= todayISO();
    var status = dropped ? "waived" : accepted ? "accepted" : done ? "submitted" : "required";
    var id = spec.sourceId + "-FA";
    return own(o, {
      filing_action_id: id, policy_transaction_id: spec.transactionId || null, renewal_decision_id: spec.renewalDecisionId || null, filing_name: kind,
      affected_filing_submission_id: "FIL-" + p.id, action_filing_submission_id: done ? "FIL-" + spec.sourceId : null,
      action_type: kind === "Surplus lines filing" && spec.action === "cancel" ? "notify" : spec.action,
      is_mandatory: true, required_by_date: spec.requiredBy, status: status,
      submitted_at: done ? spec.decidedOn : null, resolved_at: accepted ? addDays(spec.decidedOn, 3) : dropped ? spec.decidedOn : null,
      last_status_event_id: status === "required" ? null : "FSE-" + id + "-" + status,
      waiver_reason: dropped ? "The request that needed this filing was rejected." : null,
      waiver_approval_request_id: dropped ? "APR-" + spec.sourceId : null,
    });
  }

  /* ================= policy_notice_obligation =================
     Who must be told, and what makes it required: [name, source type, source id, extra]. */
  function noticeRecipients(p, interests, includeCertificates) {
    var out = [[p.holder, "statute", "RULE-notice-" + slug(p.state || "all"), {}]];
    if (p.producer && p.producer !== "Direct") out.push([p.producer, "contract", "CTR-" + slug(p.producer), { optional: true }]);
    if (includeCertificates) {
      var holders = ((p.parties && p.parties.certificateHolders) || []).slice();
      (p.documents || []).forEach(function (d) { if (d.certificateHolder && holders.indexOf(d.certificateHolder) === -1) holders.push(d.certificateHolder); });
      holders.forEach(function (n) { out.push([n, "certificate_requirement", "CH-" + slug(n), { certificateHolderId: "CH-" + slug(n) }]); });
    }
    interests.filter(function (a) { return a.notice_required; }).forEach(function (a) {
      out.push([a.party_name, "additional_interest", a.additional_interest_id, { additionalInterestId: a.additional_interest_id, days: a.notice_days }]);
    });
    return out;
  }
  function noticeRow(o, r, spec) {
    var extra = r[3], days = extra.days || spec.days, waived = spec.status === "waived";
    return own(o, {
      notice_obligation_id: spec.id, policy_id: spec.policyId, renewal_case_id: spec.renewalCaseId || null,
      trigger_type: spec.trigger, cancellation_id: spec.cancellationId || null, renewal_decision_id: spec.renewalDecisionId || null, policy_transaction_id: null,
      recipient_party_id: partyIdOf(r[0]), recipient_name: r[0], certificate_holder_id: extra.certificateHolderId || null, additional_interest_id: extra.additionalInterestId || null,
      requirement_source_type: r[1], requirement_source_id: r[2], notice_days: days, notice_due_date: addDays(spec.effective, -days), is_mandatory: !extra.optional,
      communication_id: spec.communicationId || null, communication_recipient_id: spec.communicationId ? spec.communicationId + "-R" + spec.n : null, status: spec.status,
      dispatched_at: spec.status === "dispatched" || spec.status === "delivered" ? spec.dispatchedAt || null : null,
      delivered_at: spec.status === "delivered" ? spec.deliveredAt || spec.dispatchedAt || null : null,
      waiver_reason: waived ? "The cancellation was rejected, so no notice is owed." : null,
      waiver_approval_request_id: waived ? "APR-" + spec.sourceId : null,
    });
  }

  PAS.policyRecord = function (p) {
    var o = ownershipOf(p);
    var ids = productIds(p);
    var qIds = quoteIds(p);
    var risks = riskObjectsOf(p);
    var baaId = p.mga ? idOf("BAA", p.mga + "|" + (p.carrier || "")) : null;
    var history = p.history || [];
    var byTxnId = {};
    history.forEach(function (h) { byTxnId[h.id] = h; });
    var docs = p.documents || [];
    var rec = { erd_version: PAS.ERD_VERSION };

    /* ---- policy ---- */
    rec.policy = own(o, {
      policy_id: p.id, policy_number: p.id, account_id: idOf("ACC", p.holder), account_name: p.holder,
      product_version_id: ids.product_version_id, product_name: p.product, program_version_id: ids.program_version_id, program_name: ids.program_name,
      carrier_party_id: partyIdOf(p.carrier), carrier_name: p.carrier || null, baa_id: baaId,
      administering_tenant_id: p.mga ? idOf("TEN", p.mga) : TENANT_ID, administering_name: p.mga || null,
      currency_code: "USD", status: slug(p.status), jurisdiction: p.state || null,
    });

    /* ---- policy_version, with what hangs off each version ---- */
    var allVersions = (p.versions || []).slice().sort(function (a, b) { return a.versionNo - b.versionNo; });
    function formsOn(v, isLatest) {
      var out = [];
      docs.filter(function (d) { return /Schedule|Certificate|Policy Document|Notice|DNOC/.test(d.type); }).forEach(function (d) {
        var at = PAS.versionAt(p, dayOf(d.generatedAt) || todayISO());
        if ((at && at.policyVersionId === v.policyVersionId) || (!at && isLatest)) {
          out.push(own(o, { policy_form_id: d.id, policy_version_id: v.policyVersionId, form_version_id: "FRM-" + slug(d.type) + "-" + d.version, form_name: d.name, edition: d.version, document_id: d.id }));
        }
      });
      if (isLatest) {
        var clauses = PAS.getTerms ? PAS.getTerms(p.product) : [];
        if (clauses.length) {
          var edited = clauses.filter(function (c) { return c.edited; }).length;
          out.push(own(o, { policy_form_id: v.policyVersionId + "-WORDING", policy_version_id: v.policyVersionId, form_version_id: "FRM-" + slug(p.product) + "-wording" + (edited ? "-edited" : ""), form_name: "Policy wording, " + p.product + " (" + clauses.length + " clauses" + (edited ? ", " + edited + " changed" : "") + ")", edition: edited ? "edited" : "standard", document_id: null }));
        }
      }
      return out;
    }
    var latestCurrentId = (function () {
      var cur = allVersions.filter(function (v) { return !v.supersededAt; }).sort(function (a, b) { return a.effectiveFrom < b.effectiveFrom ? -1 : 1; });
      return cur.length ? cur[cur.length - 1].policyVersionId : null;
    })();
    var versionRows = allVersions.map(function (v) {
      var current = !v.supersededAt;
      var row = own(o, {
        policy_version_id: v.policyVersionId, policy_term_id: v.policyTermId, policy_transaction_id: v.transactionId || null,
        risk_version_id: v.policyVersionId + "-RSK", product_release_id: ids.product_release_id, version_no: v.versionNo,
        effective_from: v.effectiveFrom, effective_to: v.effectiveTo, recorded_at: stamp(v.recordedAt), superseded_at: stamp(v.supersededAt),
        snapshot_hash: v.snapshotHash, status: current ? "current" : "superseded",
        is_out_of_sequence: !!v.isOutOfSequence, rebuilt: !!v.backfilled, term_no: v.termNumber,
        named_insured: v.snapshot.holder, premium: v.snapshot.premium, policy_status: v.snapshot.status,
      });
      /* Parties, lines and forms are held for current versions: a superseded version keeps its
         snapshot, which says who and what it covered. */
      row.parties = current ? partiesOfSnapshot(v.snapshot).map(function (pt, i) {
        return own(o, { policy_party_id: v.policyVersionId + "-P" + (i + 1), policy_version_id: v.policyVersionId, party_id: partyIdOf(pt.name), party_name: pt.name, role_type: pt.role, mailing_address_id: null });
      }) : [];
      row.lines = current ? asPolicyLines(coverLines(p, o, v.policyVersionId, v.snapshot.premium, v.policyVersionId, risks, "policy", v.snapshot.status === "Cancelled" ? "cancelled" : "active"), o) : [];
      row.forms = current ? formsOn(v, v.policyVersionId === latestCurrentId) : [];
      row.additional_interests = current && ON_POLICY[p.status] ? interestsFor(p, o, row, risks) : [];
      return row;
    });
    rec.risk_schedule = risks.schedule;
    rec.risk_objects = risks.objects;
    function coveragesOfVersion(vid) {
      var v = versionRows.find(function (x) { return x.policy_version_id === vid; });
      return v && v.lines.length ? v.lines[0].coverages : [];
    }
    function currentVersionsOfTerm(termNo) {
      return versionRows.filter(function (v) { return v.term_no === termNo && v.status === "current"; })
        .sort(function (a, b) { return a.effective_from < b.effective_from ? -1 : 1; });
    }

    /* ---- renewal cases (Module 27), needed by terms for their renewal status ---- */
    var renewals = history.filter(function (h) { return h.type === "Renewal" && !(h.meta && h.meta.renewalNotice); });
    var notices = history.filter(function (h) { return h.meta && h.meta.renewalNotice; });
    rec.renewal_cases = renewals.map(function (h) {
      var expiring = (p.terms || []).find(function (t) { return t.expirationDate === h.date; }) || (p.terms || []).find(function (t) { return t.termNumber === (h.termNumber || p.termNumber); });
      var expiringId = expiring ? expiring.termId : PAS.termIdOf(p.id, p.termNumber);
      var renewedId = h.status === "Completed" && expiring ? PAS.termIdOf(p.id, expiring.termNumber + 1) : null;
      var sentNotices = notices.filter(function (n) { return n.seq < h.seq || h.status === "Pending"; });
      var insuredDeclined = h.status === "Rejected" && h.meta && h.meta.declinedBy === "insured";
      var status = h.status === "Completed" ? "accepted" : insuredDeclined ? "declined" : h.status === "Rejected" ? "nonrenewed" : (sentNotices.length ? "offered" : "uw_review");
      var expiry = expiring ? expiring.expirationDate : h.date;
      var expVersions = expiring ? currentVersionsOfTerm(expiring.termNumber) : [];
      var caseId = "RNC-" + h.id;
      var assignee = h.approvedBy || (h.user && !/system|job|auto/i.test(h.user) ? h.user : null) || PAS.getPasAdminIdentity();
      var decisions = sentNotices.map(function (n) {
        return own(o, { renewal_decision_id: "RND-" + n.id, renewal_case_id: caseId, quote_version_id: "QTE-" + h.id + "-V1", decision_type: "offer_renewal", reason_code: "renewal_offer", reason_text: "Renewal notice sent", decided_by: n.user || null, decided_at: dayOf(decidedAt(n)), notice_document_id: n.id });
      });
      if (h.status === "Completed" || h.status === "Rejected") {
        var dec = (h.meta && h.meta.lastDecision) || {};
        decisions.push(own(o, {
          renewal_decision_id: "RND-" + h.id, renewal_case_id: caseId, quote_version_id: "QTE-" + h.id + "-V1",
          decision_type: h.status === "Completed" ? "offer_renewal" : insuredDeclined ? "insured_declined_offer" : "nonrenew_by_insurer",
          reason_code: h.status === "Completed" ? "insurer_approved" : insuredDeclined ? "insured_declined" : "underwriting_decision",
          reason_text: h.status === "Completed" ? ("Insurer approved; bound into term " + (expiring ? expiring.termNumber + 1 : "—") + (dec.comment ? ". " + dec.comment : "")) : (dec.comment || "Declined"),
          decided_by: dec.user || h.approvedBy || null, decided_at: dayOf(decidedAt(h)), notice_document_id: null,
        }));
      }
      return own(o, {
        renewal_case_id: caseId, policy_id: p.id, expiring_policy_term_id: expiringId, renewal_policy_term_id: renewedId,
        proposed_product_version_id: ids.product_version_id, proposed_risk_version_id: expVersions.length ? expVersions[expVersions.length - 1].risk_version_id : null,
        target_offer_date: addDays(expiry, -PAS.RENEWAL_LEAD_DAYS), nonrenewal_notice_due_date: addDays(expiry, -PAS.RENEWAL_LEAD_DAYS),
        status: status, decided_by: h.approvedBy || null,
        /* A case is opened either by the nightly renewal job or by a person, and then has an owner. */
        created_by_job_run_id: !h.user || /system|job|auto/i.test(h.user) ? "JOB-RENEWAL-" + addDays(expiry, -PAS.RENEWAL_LEAD_DAYS) : null,
        assigned_to_user_id: idOf("USR", assignee), assigned_to: assignee, renewal_quote_id: "QTE-" + h.id, ledger_transaction_id: h.id, decisions: decisions,
      });
    });

    /* ---- policy_term, with its versions, conditions and limits ---- */
    var claims = p.claims || [];
    rec.terms = (p.terms || []).map(function (t) {
      var rc = rec.renewal_cases.filter(function (c) { return c.expiring_policy_term_id === t.termId; }).pop();
      var cur = currentVersionsOfTerm(t.termNumber);
      var latestCovs = cur.length ? coveragesOfVersion(cur[cur.length - 1].policy_version_id) : [];
      var limit = parseAmount(p.sumInsured);
      var paid = 0;
      claims.forEach(function (c) {
        if (c.termNumber !== t.termNumber) return;
        (c.movements || []).forEach(function (m) { if (m.kind === "payment") paid += m.amount; });
      });
      var bucketId = t.termId + "-AGG";
      return own(o, {
        policy_term_id: t.termId, policy_id: p.id, prior_term_id: t.priorTermId || null, program_version_id: ids.program_version_id, baa_id: baaId,
        term_no: t.termNumber, effective_from: t.effectiveDate, effective_to: t.expirationDate,
        renewal_status: rc ? rc.status : null, status: slug(t.status || p.status), written_premium: t.premium == null ? null : t.premium,
        versions: versionRows.filter(function (v) { return v.term_no === t.termNumber; }),
        limit_buckets: [own(o, {
          policy_limit_bucket_id: bucketId, policy_term_id: t.termId, parent_bucket_id: null, source_limit_group_id: null,
          limit_type: "aggregate", limit_basis: "per_term", limit_amount: limit, reinstatements_allowed: 0, recoveries_restore_limit: false, currency: "USD",
          effective_from: t.effectiveDate, effective_to: t.expirationDate,
          status: slug(t.status || p.status) === "cancelled" ? "cancelled" : t.expirationDate <= todayISO() ? "expired" : limit != null && paid >= limit ? "exhausted" : "active",
          paid_against: paid, available: limit == null ? null : Math.max(0, limit - paid),
          coverages: latestCovs.map(function (c, i) {
            return own(o, { policy_limit_bucket_coverage_id: bucketId + "-C" + (i + 1), policy_limit_bucket_id: bucketId, policy_coverage_id: c.policy_coverage_id, coverage_name: c.coverage_name, erosion_category: "indemnity" });
          }),
        })],
      });
    });
    var liveTerm = rec.terms[rec.terms.length - 1] || null;

    /* ---- policy_condition and its scope ---- */
    rec.conditions = (p.conditions || []).map(function (c, i) {
      var cid = c.policyConditionId;
      return own(o, {
        policy_condition_id: cid, policy_term_id: c.policyTermId, source_quote_condition_id: c.sourceQuoteConditionId || null,
        condition_type: c.conditionType, condition_code: c.conditionCode || (slug(c.conditionType) + "_" + (i + 1)), condition_text: c.conditionText,
        due_date: c.dueDate, consequence: c.consequence, evidence: c.evidence || null,
        evidence_entity_type: c.evidenceEntityType || null, evidence_entity_id: c.evidenceEntityId || null,
        approval_request_id: c.approvalRequestId || (c.status === "waived" ? "APR-" + cid : null), verified_by: c.verifiedBy || null, satisfied_at: stamp(c.satisfiedAt),
        waived_by: c.waivedBy || null, waived_at: stamp(c.waivedAt), waiver_reason: c.waiverReason || null, status: c.status,
        created_at: stamp(c.createdAt), created_by: c.createdBy || null, carried_at_issue: c.carriedAtIssue || null,
        scopes: (c.scope ? [c.scope] : []).map(function (s, j) {
          return own(o, { policy_condition_scope_id: cid + "-SC" + (j + 1), policy_condition_id: cid, policy_coverage_id: s.policyCoverageId || null, risk_object_id: s.riskObjectId || null, risk_schedule_id: s.riskScheduleId || null });
        }),
      });
    });

    /* ---- policy_transaction, each with its own detail ---- */
    var txns = PAS.policyTransactions(p);
    var issueTxn = txns.find(function (t) { return t.transactionType === "new"; });
    var charges = chargesOf(p);
    var chargeRows = charges.map(function (c, i) {
      return own(o, {
        policy_charge_id: p.id + "-CHG" + (i + 1), policy_transaction_id: issueTxn ? issueTxn.policyTransactionId : null, reverses_policy_charge_id: null,
        charge_rule_id: "CHR-" + c.chargeType + "-" + slug(p.state || "all"), charge_type: c.chargeType, charge_name: c.name, jurisdiction: p.state || null,
        payable_to_party_id: partyIdOf(c.payableTo), payable_to_name: c.payableTo, amount: c.amount, is_refundable: c.isRefundable, currency: "USD",
      });
    });
    var stHist = p.txnStatusHistory || [];
    var changes = p.txnChanges || [];
    var termEndOf = function (termNo) { var t = (p.terms || []).find(function (x) { return x.termNumber === termNo; }); return t ? t.expirationDate : p.expirationDate; };
    var noticeRows = [];
    rec.transactions = txns.map(function (t) {
      var h = byTxnId[t.policyTransactionId] || {};
      var m = h.meta || {};
      var termNo = Number(String(t.policyTermId).split("-T").pop());
      var rated = ["new", "renew", "endorse", "audit"].indexOf(t.transactionType) !== -1;
      var row = own(o, {
        policy_transaction_id: t.policyTransactionId, policy_id: p.id, policy_term_id: t.policyTermId, seq: t.seq,
        transaction_type: t.transactionType, transaction_reason_code: t.transactionReasonCode,
        reverses_transaction_id: t.reversesTransactionId, supersedes_transaction_id: t.supersedesTransactionId,
        bind_request_id: t.bindRequestId, source_quote_version_id: t.sourceQuoteVersionId,
        rating_result_id: rated ? "RRS-" + t.policyTransactionId : null, program_version_id: ids.program_version_id, baa_id: baaId,
        operation_request_id: "OPR-" + t.policyTransactionId, is_out_of_sequence: t.isOutOfSequence,
        effective_date: t.effectiveDate, transaction_date: t.transactionDate, status: slug(t.status), title: h.title || null,
      });

      /* Written premium, split across the coverages of the version the transaction opened. */
      var change = null;
      if (h.status === "Completed") {
        if (t.transactionType === "new") change = firstTermPremium(p);
        else if (t.transactionType === "renew") change = num(m.newPremium);
        else if (h.type === "Endorsement") change = num(m.premiumImpact);
        else if (h.type === "Audit" || h.type === "Split" || h.type === "Merge") change = num(m.premiumDelta);
        else if (h.type === "Cancellation") change = -num(m.refund);
      }
      row.premiums = [];
      if (change != null) {
        var ver = PAS.versionOfTxn(p, t.policyTransactionId);
        var covs = ver ? coveragesOfVersion(ver.policyVersionId) : [];
        if (!covs.length) { var cv = currentVersionsOfTerm(termNo); covs = cv.length ? coveragesOfVersion(cv[cv.length - 1].policy_version_id) : []; }
        var annualTotal = covs.reduce(function (s, c) { return s + num(c.annual_premium); }, 0);
        var parts = covs.length ? covs.map(function (c) { return annualTotal ? c.annual_premium / annualTotal : 1 / covs.length; }) : [1];
        var running = 0;
        parts.forEach(function (share, i) {
          var isLast = i === parts.length - 1;
          var part = isLast ? change - running : Math.round(change * share);
          running += part;
          row.premiums.push(own(o, {
            policy_transaction_premium_id: t.policyTransactionId + "-WP" + (i + 1), policy_transaction_id: t.policyTransactionId,
            policy_coverage_id: covs[i] ? covs[i].policy_coverage_id : null, coverage_name: covs[i] ? covs[i].coverage_name : null, risk_object_id: null,
            written_premium_change: part, annual_premium: covs[i] ? covs[i].annual_premium : null,
            earning_start: t.effectiveDate, earning_end: termEndOf(termNo), currency_code: "USD",
          }));
        });
      }
      row.written_premium_change = change;
      row.charges = chargeRows.filter(function (c) { return c.policy_transaction_id === t.policyTransactionId; });

      row.changes = changes.filter(function (c) { return c.transactionId === t.policyTransactionId; }).map(function (c) {
        return own(o, {
          policy_transaction_change_id: c.changeId, policy_transaction_id: c.transactionId, entity_type: PARTY_ENTITY[c.fieldPath] || "policy_version",
          entity_id: c.entityId, change_type: c.changeType, field_path: c.fieldPath,
          old_value_json: c.oldValue == null ? null : JSON.stringify(c.oldValue), new_value_json: c.newValue == null ? null : JSON.stringify(c.newValue),
          rating_impact: !!c.ratingImpact, uw_impact: !!c.uwImpact, forms_impact: !!c.formsImpact, billing_impact: !!c.billingImpact,
          recorded_at: stamp(c.recordedAt), rebuilt: !!c.backfilled,
        });
      });
      row.status_history = stHist.filter(function (r) { return r.transactionId === t.policyTransactionId; }).map(function (r) {
        var decided = r.fromStatus === "Pending";
        return own(o, {
          policy_transaction_status_history_id: r.statusHistoryId, policy_transaction_id: r.transactionId,
          from_status: r.fromStatus == null ? null : slug(r.fromStatus), to_status: slug(r.toStatus), changed_at: stamp(r.changedAt), changed_by: r.changedBy || null,
          reason: r.reason || null, work_item_id: null, approval_request_id: decided ? "APR-" + r.transactionId : null, correlation_id: "COR-" + r.transactionId, rebuilt: !!r.backfilled,
        });
      });

      /* Subtype rows: exactly one of these is filled for a transaction of that kind. */
      row.cancellation = null; row.endorsement = null; row.reinstatement = null; row.premium_audit = null;
      if (h.type === "Cancellation") {
        var termRow = PAS.termOnDate(p, h.date) || (p.terms || [])[(p.terms || []).length - 1];
        var view = Object.assign({}, p, termRow ? { effectiveDate: termRow.effectiveDate, expirationDate: termRow.expirationDate, premium: termRow.premium == null ? p.premium : termRow.premium } : {});
        var cq = PAS.cancelQuote(view, m.reason || "Insured Request", m.initiatedBy || "Insured", h.date, { typeOverride: m.cancelType || m.typeOverride, dnocServedOn: m.dnocServedOn, modules: m.modules });
        var refund = h.status === "Completed" && typeof m.refund === "number" ? m.refund : Math.round(cq.refund);
        row.cancellation = own(o, {
          policy_cancellation_id: h.id + "-CAN", policy_transaction_id: h.id, cancellation_type: slug(cq.type), cancellation_reason: m.reason || "Insured Request",
          initiated_by: slug(m.initiatedBy || "Insured"), notice_sent_date: m.dnocServedOn || null, cancellation_effective_date: h.date,
          earning_rule_id: "PER-" + slug(cq.type) + "-" + slug(p.state || "all"), earned_premium: Math.round(view.premium - cq.gross), return_premium: Math.round(cq.gross),
          short_rate_penalty: Math.round(cq.penalty), fees_retained: 0, net_refund: refund, currency_code: "USD",
        });
        /* policy_notice_obligation: who must be told, by when, under what rule. */
        var reasonSpec = (PAS.CANCEL_REASONS || {})[m.reason] || (PAS.CANCEL_REASONS || {}).Other || { noticeDays: 0 };
        var days = reasonSpec.noticeDays || 0;
        if (days > 0 && PAS.requiresDnoc && PAS.requiresDnoc(m.reason || "Insured Request", m.initiatedBy || "Insured")) {
          var dnoc = docs.find(function (d) { return d.type === "DNOC" && d.transactionId === h.id; });
          var noticeStatus = h.status === "Rejected" ? "waived" : dnoc ? (dnoc.deliveryStatus === "Delivered" ? "delivered" : "dispatched") : "pending";
          var liveVersion = versionRows.find(function (v) { return v.policy_version_id === latestCurrentId; });
          noticeRecipients(p, liveVersion ? liveVersion.additional_interests : [], true).forEach(function (r, i) {
            noticeRows.push(noticeRow(o, r, {
              id: h.id + "-NO" + (i + 1), n: i + 1, sourceId: h.id, policyId: p.id, trigger: "cancellation", cancellationId: h.id + "-CAN",
              days: days, effective: h.date, status: noticeStatus, communicationId: dnoc ? dnoc.id : null,
              dispatchedAt: dnoc ? dayOf(dnoc.generatedAt) : null, deliveredAt: dnoc && dnoc.deliveredAt ? dayOf(dnoc.deliveredAt) : null,
            }));
          });
        }
      }
      if (h.type === "Endorsement" || h.type === "Transfer") {
        var by = m.initiatedBy || null;
        row.endorsement = own(o, {
          policy_endorsement_id: h.id + "-END", policy_transaction_id: h.id, endorsement_type: h.type === "Transfer" ? "change_named_insured" : slug(m.changeType || "other"),
          requested_date: m.submittedOn || h.date || null, requested_by_party_id: by === "Broker" ? partyIdOf(p.producer) : by === "Insured" ? partyIdOf(p.holder) : null, requested_by: by,
        });
      }
      if (h.type === "Reinstatement") {
        var cancelBefore = history.filter(function (c) { return c.type === "Cancellation" && c.status !== "Rejected" && c.seq < h.seq; }).pop();
        var gap = num(m.gapDays);
        row.reinstatement = own(o, {
          policy_reinstatement_id: h.id + "-REI", policy_transaction_id: h.id, cancelled_transaction_id: cancelBefore ? cancelBefore.id : null,
          has_lapse: gap > 0, lapse_from: gap > 0 && cancelBefore ? cancelBefore.date : null, lapse_to: gap > 0 && cancelBefore ? addDays(cancelBefore.date, gap) : null,
          conditions_satisfied_date: h.status === "Completed" ? dayOf(decidedAt(h)) : null, reinstatement_fee: m.fee != null ? num(m.fee) : 0,
          outstanding_premium_collected: m.outstanding != null ? num(m.outstanding) : null, currency_code: "USD",
        });
      }
      if (h.type === "Audit") {
        var ch = changes.find(function (c) { return c.transactionId === h.id && c.fieldPath === "premium"; });
        var deposit = ch ? num(ch.oldValue) : num(p.premium);
        var delta = num(m.premiumDelta);
        var lt = (p.terms || [])[(p.terms || []).length - 1];
        var disputed = m.disputeStatus && m.disputeStatus !== "none";
        var auditor = h.status === "Completed" ? ((m.lastDecision && m.lastDecision.user) || h.approvedBy || h.user || null) : null;
        var reported = m.reportedExposure ? parseAmount(m.reportedExposure) : null;
        var audited = m.auditedExposure ? parseAmount(m.auditedExposure) : null;
        var auditId = h.id + "-AUD";
        var ver1 = PAS.versionOfTxn(p, h.id);
        var auditCovs = ver1 ? coveragesOfVersion(ver1.policyVersionId) : [];
        var unit = String(m.reportedExposure || "").replace(/^[^a-z]*/i, "") || "value";
        row.premium_audit = own(o, {
          premium_audit_id: auditId, policy_term_id: t.policyTermId, policy_transaction_id: h.id,
          audit_type: slug(m.auditType || "final"), audit_method: m.method ? slug(m.method) : null,
          auditor_party_id: partyIdOf(auditor), auditor_name: auditor,
          audit_period_start: lt ? lt.effectiveDate : null, audit_period_end: lt ? lt.expirationDate : null,
          due_date: addDays(m.submittedOn || h.date, 30), completed_date: h.status === "Completed" ? dayOf(decidedAt(h)) : null,
          audit_status: disputed ? "disputed" : h.status === "Completed" ? "completed" : h.status === "Rejected" ? "closed" : "in_progress",
          reported_basis_total: reported, audited_basis_total: audited,
          deposit_premium: deposit, final_earned_premium: deposit + delta, premium_difference: delta, currency_code: "USD",
          dispute_status: m.disputeStatus || "none", dispute_approval_request_id: disputed ? "APR-" + auditId : null,
          complaint_id: disputed ? "CMP-" + auditId : null, report_document_id: h.status === "Completed" ? "DOC-" + auditId : null,
          exposures: reported == null || audited == null ? [] : [own(o, {
            audit_exposure_id: auditId + "-X1", premium_audit_id: auditId, policy_coverage_id: auditCovs[0] ? auditCovs[0].policy_coverage_id : null,
            risk_object_id: risks.objects[0].risk_object_id, risk_object_name: risks.objects[0].risk_object_name,
            class_code_id: "CLS-" + slug(p.product), exposure_type_id: "EXT-" + slug(unit) + "_value",
            reported_exposure: reported, audited_exposure: audited,
            rate_applied: audited === reported ? 0 : Number((delta / (audited - reported)).toFixed(6)), premium_delta: delta,
          })],
        });
      }
      row.notice_obligations = noticeRows.filter(function (n) { return n.cancellation_id === h.id + "-CAN"; });
      return row;
    });

    /* Non-renewal by the insurer: the insured, the producer and any lender must be told by the
       notice date. */
    var latestVersion = versionRows.find(function (v) { return v.policy_version_id === latestCurrentId; });
    rec.renewal_cases.forEach(function (rc) {
      if (rc.status !== "nonrenewed") return;
      var decision = rc.decisions.filter(function (d) { return d.decision_type === "nonrenew_by_insurer"; })[0] || {};
      var expiring = (p.terms || []).find(function (t) { return t.termId === rc.expiring_policy_term_id; });
      var expiry = expiring ? expiring.expirationDate : p.expirationDate;
      noticeRecipients(p, latestVersion ? latestVersion.additional_interests : [], false).forEach(function (r, i) {
        var row = noticeRow(o, r, {
          id: rc.renewal_case_id + "-NO" + (i + 1), n: i + 1, sourceId: rc.renewal_case_id, policyId: p.id, trigger: "nonrenewal",
          renewalCaseId: rc.renewal_case_id, renewalDecisionId: decision.renewal_decision_id, days: PAS.RENEWAL_LEAD_DAYS, effective: expiry,
          status: "dispatched", dispatchedAt: decision.decided_at,
        });
        /* The statutory date is the one the renewal case tracks. */
        if (!r[3].days) row.notice_due_date = rc.nonrenewal_notice_due_date;
        noticeRows.push(row);
      });
    });
    rec.notice_obligations = noticeRows;

    /* ---- policy_filing_action ---- */
    rec.filing_actions = [];
    var kind = filingKindOf(p);
    if (kind) {
      var FILING_FOR = { cancel: "cancel", reinstate: "reinstate", endorse: "amend" };
      rec.transactions.forEach(function (t) {
        var action = FILING_FOR[t.transaction_type];
        if (!action) return;
        var h = byTxnId[t.policy_transaction_id];
        rec.filing_actions.push(filingAction(p, o, kind, {
          sourceId: h.id, transactionId: h.id, action: action, status: h.status, decidedOn: dayOf(decidedAt(h)), requiredBy: t.effective_date,
        }));
      });
      rec.renewal_cases.forEach(function (rc) {
        if (rc.status !== "nonrenewed") return;
        var d = rc.decisions.filter(function (x) { return x.decision_type === "nonrenew_by_insurer"; })[0];
        if (d) rec.filing_actions.push(filingAction(p, o, kind, {
          sourceId: d.renewal_decision_id, renewalDecisionId: d.renewal_decision_id, action: "notify", status: "Completed", decidedOn: d.decided_at, requiredBy: rc.nonrenewal_notice_due_date,
        }));
      });
    }
    rec.additional_interests = [];
    versionRows.forEach(function (v) { rec.additional_interests = rec.additional_interests.concat(v.additional_interests); });
    rec.current_interests = latestVersion ? latestVersion.additional_interests : [];

    /* ---- earned_premium and policy_charge_earning: live term, per fiscal period (calendar month) ----
       Each row is the movement in that period; unearned is what is left at the period's end. */
    rec.earned_premium = [];
    rec.charge_earning = [];
    var onPolicy = ON_POLICY[p.status] || allVersions.length > 0;
    function earningWindow(term) {
      var cancelled = history.filter(function (h) { return h.type === "Cancellation" && h.status === "Completed"; }).pop();
      var stop = p.status === "Cancelled" && cancelled ? cancelled.date : term.effective_to;
      return { start: term.effective_from, end: term.effective_to, upTo: todayISO() < stop ? todayISO() : stop };
    }
    /* A month's earning is computed when it closes; the open month, today. */
    function computedAt(fiscalPeriodId) {
      var end = monthEnd(fiscalPeriodId.replace(/^FP-/, ""));
      return (end < todayISO() ? end : todayISO()) + " 23:59";
    }
    function earnRows(win, total, idBase, refundable) {
      var out = [];
      var termDays = Math.max(1, daysBetween(win.start, win.end));
      if (!(win.upTo > win.start)) return out;
      var prev = 0;
      monthsBetween(win.start, win.upTo).forEach(function (ym) {
        var end = monthEnd(ym) < win.upTo ? monthEnd(ym) : win.upTo;
        var elapsed = Math.max(0, daysBetween(win.start, addDays(end, 1)));
        var toDate = refundable === false ? total : Math.round(total * Math.min(1, elapsed / termDays));
        out.push({ id: idBase + "-" + ym, fiscal_period_id: "FP-" + ym, movement_type: "period_movement", earned_amount: toDate - prev, earned_to_date: toDate, unearned_amount: total - toDate });
        prev = toDate;
      });
      return out;
    }
    if (onPolicy && liveTerm && liveTerm.written_premium != null) {
      var win = earningWindow(liveTerm);
      var lv = currentVersionsOfTerm(liveTerm.term_no);
      var liveCovs = lv.length ? coveragesOfVersion(lv[lv.length - 1].policy_version_id) : [];
      var liveView = Object.assign({}, p, { premium: liveTerm.written_premium });
      PAS.coverageBreakdown(liveView).forEach(function (c, i) {
        var cov = liveCovs[i];
        earnRows(win, c.premium, liveTerm.policy_term_id + "-" + slug(c.name), true).forEach(function (r) {
          rec.earned_premium.push(own(o, {
            earned_premium_id: r.id, policy_id: p.id, policy_term_id: liveTerm.policy_term_id, policy_coverage_id: cov ? cov.policy_coverage_id : null, coverage_name: c.name,
            fiscal_period_id: r.fiscal_period_id, movement_type: r.movement_type, earned_amount: r.earned_amount, unearned_amount: r.unearned_amount,
            earned_to_date: r.earned_to_date, coverage_premium: c.premium, reverses_earned_premium_id: null, original_fiscal_period_id: null, currency_code: "USD",
          }));
        });
      });
    }
    var firstTerm = rec.terms[0];
    if (onPolicy && firstTerm && chargeRows.length) {
      var cWin = earningWindow(firstTerm);
      if (rec.terms.length > 1) cWin.upTo = firstTerm.effective_to < cWin.upTo ? firstTerm.effective_to : cWin.upTo;
      chargeRows.forEach(function (c) {
        earnRows(cWin, c.amount, c.policy_charge_id, c.is_refundable ? true : false).forEach(function (r, i) {
          if (!c.is_refundable && i > 0) return;
          rec.charge_earning.push(own(o, {
            policy_charge_earning_id: r.id, policy_charge_id: c.policy_charge_id, charge_name: c.charge_name, fiscal_period_id: r.fiscal_period_id, movement_type: r.movement_type,
            earned_amount: r.earned_amount, unearned_amount: r.unearned_amount, refundable_amount: c.is_refundable ? r.unearned_amount : 0,
            reverses_policy_charge_earning_id: null, original_fiscal_period_id: null, currency_code: "USD",
            computed_at: computedAt(r.fiscal_period_id),
          }));
        });
      });
    }

    /* ---- quote, quote_version and what it quoted (Module 9) ---- */
    var iqm = p.quote && p.quote.issuedQuoteMeta;
    var q = (p.quote && p.quote.quote) || {};
    var chargesTotal = charges.reduce(function (s, c) { return s + c.amount; }, 0);
    var t1 = (p.terms || [])[0] || { effectiveDate: p.effectiveDate, expirationDate: p.expirationDate };
    var revisions = quoteRevisions(p);
    var bindId = bindRequestId(p);
    var openStatus = bindId ? "bound" : (p.status === "Declined" ? "declined" : "open");
    var v1Premium = revisions.length ? revisions[0].meta.quoteRevision.previousPremium : (p.quote ? num(q.finalPremium) - chargesTotal : firstTermPremium(p));
    function ctxHash(parts) { return hashOf(JSON.stringify(parts)); }
    var nbVersions = [{ no: 1, premium: v1Premium, validUntil: iqm && iqm.quoteDate ? addDays(iqm.quoteDate, 30) : null, status: revisions.length ? "superseded" : openStatus, reason: null }];
    revisions.forEach(function (h, i) {
      var r = h.meta.quoteRevision;
      nbVersions.push({ no: r.versionNo, premium: r.newPremium, validUntil: addDays(h.date, 30), status: i === revisions.length - 1 ? openStatus : "superseded", reason: r.reason || h.detail || null });
    });
    var subjectivities = (p.binder && p.binder.subjectivities) || [];
    var nbQuote = own(o, {
      quote_id: qIds.quoteId, quote_no: qIds.quoteNo, quote_type: "new_business", renewal_case_id: null, carrier_party_id: partyIdOf(p.carrier), carrier_name: p.carrier || null,
      status: p.status === "Declined" ? "declined" : (bindId ? "bound" : "open"), source: p.quote ? "imported" : "rebuilt",
      versions: nbVersions.map(function (nv) {
        var vid = qIds.quoteId + "-V" + nv.no;
        var isLatest = vid === qIds.versionId;
        var qv = own(o, {
          quote_version_id: vid, quote_id: qIds.quoteId, version_no: nv.no, effective_date: t1.effectiveDate, expiration_date: t1.expirationDate,
          total_premium: nv.premium, total_charges: chargesTotal, rating_version: q.ratingVersion || null,
          calculation_context_hash: ctxHash([p.product, p.state, q.ratingVersion || null, nv.premium, chargesTotal, nv.no]),
          valid_until: nv.validUntil, status: nv.status, revision_reason: nv.reason,
        });
        var basePremium = p.quote ? num(q.coveragePremium) : nv.premium;
        qv.lines = isLatest ? asQuoteLines(coverLines(p, o, vid, basePremium, vid, risks, "quote"), o) : [];
        qv.charges = isLatest ? charges.map(function (c, i) {
          return own(o, { quote_charge_id: vid + "-CHG" + (i + 1), quote_version_id: vid, charge_type: c.chargeType, charge_name: c.name, jurisdiction: p.state || q.state || null, payable_to_party_id: partyIdOf(c.payableTo), payable_to_name: c.payableTo, amount: c.amount, is_refundable: c.isRefundable, currency: "USD" });
        }) : [];
        qv.forms = isLatest && PAS.getTerms && PAS.getTerms(p.product).length ? [own(o, { quote_form_id: vid + "-F1", quote_version_id: vid, form_version_id: "FRM-" + slug(p.product) + "-wording", form_name: "Policy wording, " + p.product })] : [];
        qv.conditions = isLatest ? subjectivities.map(function (s, i) {
          var qcId = qIds.quoteId + "-V1-QC" + (i + 1);
          return own(o, {
            quote_condition_id: qcId, quote_version_id: vid, condition_type: "document_requirement", condition_code: slug(s.label).slice(0, 40), condition_text: s.label,
            requirement_stage: s.stage === "post_bind" ? "post_bind" : "pre_bind", blocks_bind: !!PAS.subjectivityBlocksIssue(s), due_date: s.dueDate || null,
            commitment_text: s.stage === "post_bind" ? "To be provided after bind" : null,
            status: s.met ? "satisfied" : s.waived ? "waived" : "open", waived_by: s.waivedBy || null, waived_at: stamp(s.waivedAt), waiver_reason: s.waiverReason || null,
            scopes: [],
          });
        }) : [];
        return qv;
      }),
    });
    rec.quotes = [nbQuote].concat(renewals.map(function (h) {
      var expiring = (p.terms || []).find(function (t) { return t.expirationDate === h.date; });
      var prem = h.meta && h.meta.newPremium != null ? num(h.meta.newPremium) : (expiring && expiring.premium != null ? expiring.premium : null);
      var st = h.status === "Completed" ? "bound" : h.status === "Rejected" ? "declined" : "open";
      return own(o, {
        quote_id: "QTE-" + h.id, quote_no: "R-" + h.id, quote_type: "renewal", renewal_case_id: "RNC-" + h.id, carrier_party_id: partyIdOf(p.carrier), carrier_name: p.carrier || null,
        status: st, source: "renewal",
        versions: [Object.assign(own(o, {
          quote_version_id: "QTE-" + h.id + "-V1", quote_id: "QTE-" + h.id, version_no: 1, effective_date: h.date, expiration_date: PAS.addYears(h.date, 1),
          total_premium: prem, premium_is_expiring: !(h.meta && h.meta.newPremium != null), total_charges: null, rating_version: null,
          calculation_context_hash: ctxHash([p.product, p.state, h.id, prem]), valid_until: addDays(h.date, -1), status: st, revision_reason: null,
        }), { lines: [], charges: [], forms: [], conditions: [] })],
      });
    }));

    /* ---- bind_request ---- */
    rec.bind_request = null;
    if (bindId) {
      var uwApprove = history.filter(function (h) { return h.type === "Underwriting" && /Approve/.test(h.title || ""); }).pop();
      var issue = history.find(function (h) { return h.type === "Issuance"; });
      var anchor = uwApprove || issue;
      var referred = history.some(function (h) { return h.type === "Underwriting" && /Refer/.test(h.title || ""); });
      var decision = PAS.underwritingDecision(Object.assign({}, p, { premium: firstTermPremium(p) }));
      var overAuthority = decision.failed.some(function (g) { return g.key === "authority"; });
      var requester = anchor ? (anchor.approvedBy || anchor.user || null) : null;
      rec.bind_request = own(o, {
        bind_request_id: bindId, quote_version_id: qIds.versionId, requested_by_user_id: idOf("USR", requester), requested_by: requester,
        requested_at: (p.binder && p.binder.boundOn) || (anchor ? dayOf(decidedAt(anchor)) : null), effective_date: t1.effectiveDate,
        authority_check_result: referred || overAuthority ? "referred" : "within_authority", status: p.status === "Bound" ? "bound" : "issued",
        binder_number: p.binder ? p.binder.number : null,
      });
    }
    return rec;
  };

  /* ================= the same record as flat ERD tables =================
     For the Data model reference page and for tests: every ERD table this record fills, with
     its ERD columns in ERD order and one array of raw values per row. Screens use
     PAS.policyRecord, never this. */
  var OWN = ["tenant_id", "org_id"];
  var TABLES = [
    ["policy", "Module 10", "Derived", OWN.concat(["policy_id", "policy_number", "account_id", "product_version_id", "program_version_id", "carrier_party_id", "baa_id", "administering_tenant_id", "currency_code", "status"]), function (r) { return [r.policy]; }],
    ["policy_term", "Module 10", "Recorded", OWN.concat(["policy_term_id", "policy_id", "prior_term_id", "program_version_id", "baa_id", "term_no", "effective_from", "effective_to", "renewal_status", "status"]), function (r) { return r.terms; }],
    ["policy_transaction", "Module 10", "Derived", OWN.concat(["policy_transaction_id", "policy_id", "policy_term_id", "transaction_type", "transaction_reason_code", "reverses_transaction_id", "supersedes_transaction_id", "bind_request_id", "source_quote_version_id", "rating_result_id", "program_version_id", "baa_id", "operation_request_id", "is_out_of_sequence", "effective_date", "transaction_date", "status"]), function (r) { return r.transactions; }],
    ["policy_version", "Module 10", "Recorded", OWN.concat(["policy_version_id", "policy_term_id", "policy_transaction_id", "risk_version_id", "product_release_id", "version_no", "effective_from", "effective_to", "recorded_at", "superseded_at", "snapshot_hash", "status"]), function (r) { return allVersionsOf(r); }],
    ["policy_party", "Module 10", "Derived", OWN.concat(["policy_party_id", "policy_version_id", "party_id", "role_type", "mailing_address_id"]), function (r) { return flat(allVersionsOf(r), "parties"); }],
    ["policy_line", "Module 10", "Derived", OWN.concat(["policy_line_id", "policy_version_id", "product_component_id", "lob_code", "annual_premium", "currency", "status"]), function (r) { return linesOf(r); }],
    ["policy_coverage", "Module 10", "Derived", OWN.concat(["policy_coverage_id", "policy_version_id", "policy_line_id", "product_coverage_id", "limit_json", "deductible_json", "terms_json", "annual_premium", "currency", "status"]), function (r) { return flat(linesOf(r), "coverages"); }],
    ["policy_coverage_risk", "Module 10", "Derived", OWN.concat(["policy_coverage_risk_id", "policy_coverage_id", "risk_object_id", "risk_schedule_id", "object_premium"]), function (r) { return flat(flat(linesOf(r), "coverages"), "risks"); }],
    ["policy_charge", "Module 10", "Derived", OWN.concat(["policy_charge_id", "policy_transaction_id", "reverses_policy_charge_id", "charge_rule_id", "charge_type", "jurisdiction", "payable_to_party_id", "amount", "is_refundable", "currency"]), function (r) { return flat(r.transactions, "charges"); }],
    ["policy_form", "Module 10", "Derived", OWN.concat(["policy_form_id", "policy_version_id", "form_version_id", "document_id"]), function (r) { return flat(allVersionsOf(r), "forms"); }],
    ["policy_transaction_premium", "Module 10", "Derived", OWN.concat(["policy_transaction_premium_id", "policy_transaction_id", "policy_coverage_id", "risk_object_id", "written_premium_change", "annual_premium", "earning_start", "earning_end", "currency_code"]), function (r) { return flat(r.transactions, "premiums"); }],
    ["earned_premium", "Module 10", "Derived", OWN.concat(["earned_premium_id", "policy_coverage_id", "fiscal_period_id", "movement_type", "earned_amount", "unearned_amount", "reverses_earned_premium_id", "original_fiscal_period_id", "currency_code"]), function (r) { return r.earned_premium; }],
    ["policy_charge_earning", "Module 10", "Derived", OWN.concat(["policy_charge_earning_id", "policy_charge_id", "fiscal_period_id", "movement_type", "earned_amount", "unearned_amount", "refundable_amount", "reverses_policy_charge_earning_id", "original_fiscal_period_id", "currency_code", "computed_at"]), function (r) { return r.charge_earning; }],
    ["policy_condition", "Module 10", "Recorded", OWN.concat(["policy_condition_id", "policy_term_id", "source_quote_condition_id", "condition_type", "condition_code", "condition_text", "due_date", "consequence", "evidence", "evidence_entity_type", "evidence_entity_id", "approval_request_id", "verified_by", "satisfied_at", "waived_by", "waived_at", "waiver_reason", "status"]), function (r) { return r.conditions; }],
    ["policy_condition_scope", "Module 10", "Recorded", OWN.concat(["policy_condition_scope_id", "policy_condition_id", "policy_coverage_id", "risk_object_id", "risk_schedule_id"]), function (r) { return flat(r.conditions, "scopes"); }],
    ["policy_limit_bucket", "Module 10", "Derived", OWN.concat(["policy_limit_bucket_id", "policy_term_id", "parent_bucket_id", "source_limit_group_id", "limit_type", "limit_basis", "limit_amount", "reinstatements_allowed", "recoveries_restore_limit", "currency", "effective_from", "effective_to", "status"]), function (r) { return flat(r.terms, "limit_buckets"); }],
    ["policy_limit_bucket_coverage", "Module 10", "Derived", OWN.concat(["policy_limit_bucket_coverage_id", "policy_limit_bucket_id", "policy_coverage_id", "erosion_category"]), function (r) { return flat(flat(r.terms, "limit_buckets"), "coverages"); }],
    ["policy_cancellation", "Module 10", "Derived", OWN.concat(["policy_cancellation_id", "policy_transaction_id", "cancellation_type", "initiated_by", "notice_sent_date", "cancellation_effective_date", "earning_rule_id", "earned_premium", "return_premium", "short_rate_penalty", "fees_retained", "net_refund", "currency_code"]), function (r) { return one(r.transactions, "cancellation"); }],
    ["policy_endorsement", "Module 10", "Derived", OWN.concat(["policy_endorsement_id", "policy_transaction_id", "endorsement_type", "requested_date", "requested_by_party_id"]), function (r) { return one(r.transactions, "endorsement"); }],
    ["policy_reinstatement", "Module 10", "Derived", OWN.concat(["policy_reinstatement_id", "policy_transaction_id", "cancelled_transaction_id", "has_lapse", "lapse_from", "lapse_to", "conditions_satisfied_date", "reinstatement_fee", "currency_code"]), function (r) { return one(r.transactions, "reinstatement"); }],
    ["policy_premium_audit", "Module 10", "Derived", OWN.concat(["premium_audit_id", "policy_term_id", "policy_transaction_id", "audit_type", "audit_method", "auditor_party_id", "audit_period_start", "audit_period_end", "due_date", "completed_date", "audit_status", "reported_basis_total", "audited_basis_total", "deposit_premium", "final_earned_premium", "premium_difference", "currency_code", "dispute_status", "dispute_approval_request_id", "complaint_id", "report_document_id"]), function (r) { return one(r.transactions, "premium_audit"); }],
    ["policy_audit_exposure", "Module 10", "Derived", OWN.concat(["audit_exposure_id", "premium_audit_id", "policy_coverage_id", "risk_object_id", "class_code_id", "exposure_type_id", "reported_exposure", "audited_exposure", "rate_applied", "premium_delta"]), function (r) { return flat(one(r.transactions, "premium_audit"), "exposures"); }],
    ["policy_transaction_change", "Module 10", "Recorded", OWN.concat(["policy_transaction_change_id", "policy_transaction_id", "entity_type", "entity_id", "change_type", "field_path", "old_value_json", "new_value_json", "rating_impact", "uw_impact", "forms_impact", "billing_impact"]), function (r) { return flat(r.transactions, "changes"); }],
    ["policy_transaction_status_history", "Module 10", "Recorded", OWN.concat(["policy_transaction_status_history_id", "policy_transaction_id", "from_status", "to_status", "changed_at", "changed_by", "reason", "work_item_id", "approval_request_id", "correlation_id"]), function (r) { return flat(r.transactions, "status_history"); }],
    ["policy_notice_obligation", "Module 10", "Derived", OWN.concat(["notice_obligation_id", "trigger_type", "cancellation_id", "renewal_decision_id", "policy_transaction_id", "recipient_party_id", "certificate_holder_id", "additional_interest_id", "requirement_source_type", "requirement_source_id", "notice_days", "notice_due_date", "is_mandatory", "communication_id", "communication_recipient_id", "status", "dispatched_at", "delivered_at", "waiver_reason", "waiver_approval_request_id"]), function (r) { return r.notice_obligations; }],
    ["policy_filing_action", "Module 10", "Derived", OWN.concat(["filing_action_id", "policy_transaction_id", "renewal_decision_id", "affected_filing_submission_id", "action_filing_submission_id", "action_type", "is_mandatory", "required_by_date", "status", "submitted_at", "resolved_at", "last_status_event_id", "waiver_reason", "waiver_approval_request_id"]), function (r) { return r.filing_actions; }],
    ["policy_additional_interest", "Module 10", "Derived", OWN.concat(["additional_interest_id", "policy_version_id", "party_id", "interest_type", "risk_object_id", "loan_reference", "notice_required", "notice_days", "form_version_id", "effective_from", "effective_to"]), function (r) { return r.additional_interests; }],
    ["renewal_case", "Module 27", "Derived", OWN.concat(["renewal_case_id", "policy_id", "expiring_policy_term_id", "renewal_policy_term_id", "proposed_product_version_id", "proposed_risk_version_id", "target_offer_date", "nonrenewal_notice_due_date", "status", "created_by_job_run_id", "assigned_to_user_id"]), function (r) { return r.renewal_cases; }],
    ["renewal_decision", "Module 27", "Derived", OWN.concat(["renewal_decision_id", "renewal_case_id", "quote_version_id", "decision_type", "reason_code", "reason_text", "decided_by", "decided_at", "notice_document_id"]), function (r) { return flat(r.renewal_cases, "decisions"); }],
  ];
  function flat(list, key) { var out = []; (list || []).forEach(function (x) { (x[key] || []).forEach(function (y) { out.push(y); }); }); return out; }
  function one(list, key) { return (list || []).map(function (x) { return x[key]; }).filter(Boolean); }
  function allVersionsOf(r) { return flat(r.terms, "versions"); }
  function linesOf(r) { return flat(allVersionsOf(r), "lines"); }

  /* Returns [{ name, module, kind, columns, rows, objects }]. kind is "Recorded" (written when a
     change is saved) or "Derived" (built from stored data). */
  PAS.pasRecordTables = function (p, rec) {
    rec = rec || PAS.policyRecord(p);
    return TABLES.map(function (t) {
      var objs = t[4](rec) || [];
      return { name: t[0], module: t[1], kind: t[2], columns: t[3], objects: objs, rows: objs.map(function (o) { return t[3].map(function (c) { return o[c] === undefined ? null : o[c]; }); }) };
    });
  };
  PAS.PAS_ERD_TABLE_NAMES = TABLES.map(function (t) { return t[0]; });

  /* ================= shared vocabulary for every screen =================
     The ERD names and links every desk, ledger and directory uses, so a screen never invents its
     own word for a PAS record. */
  PAS.erdTxnTypeOf = erdTxnType;
  PAS.erdReasonCodeOf = reasonCode;
  PAS.ERD_TXN_TYPE_LABELS = {
    "new": "New business", renew: "Renewal", endorse: "Endorsement", cancel: "Cancellation", reinstate: "Reinstatement",
    audit: "Premium audit", correct: "Correction",
  };
  /* Where a ledger row lives in the ERD. Policy transactions are policy_transaction; the rest belong
     to the submission, underwriting, bind and servicing tables. */
  PAS.erdTableOfTxn = function (p, h) {
    if (erdTxnType(p, h)) return "policy_transaction";
    if (h.type === "Underwriting") return "underwriting_case";
    if (h.type === "Submission") return "submission";
    if (h.type === "Renewal") return "renewal_case";
    if (h.type === "Transfer") return "policy_transaction";
    return null;
  };
  /* ================= display layer =================
     The ERD names above are the data model. Screens never show them: everything visible goes
     through these, so a user reads PAS business language ("Endorsement", "Version", "Bind
     request") while the data underneath stays mapped to the ERD exactly. */
  var VALUE_WORDS = {
    "new": "New business", renew: "Renewal", endorse: "Endorsement", cancel: "Cancellation", reinstate: "Reinstatement",
    audit: "Premium audit", correct: "Correction",
    new_business: "New business", within_authority: "Within authority", uw_review: "Underwriting review",
    mga: "MGA", mga_fee: "MGA fee", uw: "Underwriting", lob: "Line of business", holder: "Named insured",
    sl_tax: "Surplus lines tax", per_term: "Per term", pre_bind: "Pre-bind", post_bind: "Post-bind",
    nonrenewed: "Non-renewed", nonrenew_by_insurer: "Non-renewed by insurer", offer_renewal: "Renewal offered",
    insured_declined_offer: "Insured declined offer", insured_accepted: "Insured accepted", change_named_insured: "Change of named insured",
    named_insured: "Named insured", additional_insured: "Additional insured", period_movement: "Movement in the month",
    opening_balance: "Opening balance", current_period_correction: "Correction in the month", certificate_requirement: "Certificate requirement",
    pro_rata: "Pro rata", short_rate: "Short rate", non_renewed: "Non-renewed", nonrenewal: "Non-renewal",
  };
  var HEADER_WORDS = {
    policy_number: "Policy", policy_term_id: "Term", prior_term_id: "Renewed from", term_no: "Term", policy_transaction_id: "Transaction",
    policy_version_id: "Version", transaction_type: "Type", transaction_reason_code: "Reason", is_out_of_sequence: "Out of sequence",
    reverses_transaction_id: "Reverses", supersedes_transaction_id: "Replaces", bind_request_id: "Bind request",
    source_quote_version_id: "Quote version", quote_version_id: "Quote version", quote_id: "Quote", quote_no: "Quote number",
    renewal_case_id: "Renewal case", expiring_policy_term_id: "Expiring term", renewal_policy_term_id: "New term",
    party_id: "Party ID", role_type: "Role", mailing_address_id: "Mailing address", snapshot_hash: "Fingerprint",
    recorded_at: "Recorded", superseded_at: "Replaced", effective_from: "Effective from", effective_to: "Effective to",
    charge_type: "Charge", payable_to: "Payable to", is_refundable: "Refundable", lob: "Line of business",
    "account (named insured party)": "Named insured", carrier_party: "Carrier", "administering MGA": "MGA", currency: "Currency",
    txn_premium_id: "ID", written_premium_change: "Written premium change", earning_start: "Earning from", earning_end: "Earning to",
    fiscal_period: "Month", earned_to_date: "Earned to date", limit_bucket_id: "ID", limit_type: "Limit", limit_basis: "Basis",
    limit_amount: "Amount", eroded_by_payments: "Paid against it", requirement_stage: "Stage", blocks_bind: "Blocks issue",
    authority_check_result: "Authority check", cancelled_transaction_id: "Cancellation", has_lapse: "Lapse",
    return_before_penalty: "Return premium before penalty", short_rate_penalty: "Short-rate penalty", net_refund: "Net refund",
    notice_sent_date: "Notice sent", old_value: "Before", new_value: "After", rating: "Affects rating", uw: "Affects underwriting",
    forms: "Affects forms", billing: "Affects billing", from_status: "From", to_status: "To", changed_at: "When", changed_by: "By",
    target_offer_date: "Offer due", nonrenewal_notice_due_date: "Non-renewal notice due", decided_by: "Decided by", decided_at: "When",
    decision_type: "Decision", valid_until: "Valid until", total_premium: "Premium", total_charges: "Fees and taxes",
    rating_version: "Rating version", line_premium: "Premium", annual_premium: "Annual premium", "named insured": "Named insured",
    "out of sequence": "Out of sequence", "evidence / waiver reason": "Evidence or waiver reason", "deposit_premium": "Deposit premium",
    final_earned_premium: "Final earned premium", premium_difference: "Difference", outstanding_premium_collected: "Outstanding premium collected",
  };
  function sentence(s) { s = String(s).replace(/_/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase().trim(); return s.charAt(0).toUpperCase() + s.slice(1); }
  /* Column heading: a business word, never a column name. The first column is the row's own id. */
  PAS.displayHeader = function (h, isFirst) {
    if (HEADER_WORDS[h]) return HEADER_WORDS[h];
    if (isFirst && /_id$/.test(h)) return "ID";
    return sentence(String(h).replace(/_id$/, "").replace(/^policy_/, ""));
  };
  /* Cell value: stored codes (within_authority, named_insured, sumInsured) become words; ids,
     amounts, dates and sentences pass through unchanged. */
  PAS.displayValue = function (v) {
    if (typeof v !== "string") return v;
    if (VALUE_WORDS[v]) return VALUE_WORDS[v];
    if (/^[a-z]+(_[a-z0-9]+)+$/.test(v) || /^[a-z]+([A-Z][a-z]+)+$/.test(v)) return sentence(v);
    if (/^[a-z]+$/.test(v)) return v.charAt(0).toUpperCase() + v.slice(1);
    return v;
  };
  PAS.displayNote = function (n) { return n; };
  /* A ledger row's business type, as it is recorded: Reissue is recorded as a correction, a
     transfer as an endorsement. */
  PAS.recordedAsLabel = function (p, h) {
    var t = erdTxnType(p, h);
    return t ? VALUE_WORDS[t] : null;
  };
  /* Each kind of record has one home tab on the policy page; every link to it goes there. */
  var RECORD_TAB = {
    policy: "cover", policy_line: "cover", policy_coverage: "cover", policy_coverage_risk: "cover", policy_charge: "cover",
    policy_condition: "cover", policy_condition_scope: "cover",
    policy_party: "parties", policy_additional_interest: "parties",
    policy_term: "terms", policy_version: "terms", policy_limit_bucket: "terms", policy_limit_bucket_coverage: "terms", renewal_case: "terms", renewal_decision: "terms",
    policy_transaction: "transactions", policy_cancellation: "transactions", policy_endorsement: "transactions", policy_reinstatement: "transactions",
    policy_premium_audit: "transactions", policy_audit_exposure: "transactions", policy_transaction_change: "transactions", policy_transaction_status_history: "transactions",
    policy_transaction_premium: "premium", earned_premium: "premium", policy_charge_earning: "premium",
    policy_form: "documents", policy_notice_obligation: "documents", policy_filing_action: "documents",
  };
  PAS.recordsTab = function (table) { return RECORD_TAB[table] || "cover"; };
  /* key, when given, opens one record: a transaction id on Transactions, a term number on Terms. */
  /* Quoting and binding happen before PAS, so their records have no page here: a reference to one
     is plain text, not a link. */
  var NO_PAGE = { quote: 1, quote_version: 1, quote_line: 1, quote_coverage: 1, quote_coverage_risk: 1, quote_charge: 1, quote_form: 1, quote_condition: 1, quote_condition_scope: 1, bind_request: 1 };
  PAS.recordsHref = function (policyId, table, key) {
    if (NO_PAGE[table]) return "";
    var tab = PAS.recordsTab(table);
    var extra = key == null ? "" : tab === "transactions" ? "&txn=" + encodeURIComponent(key) : tab === "terms" ? "&term=" + encodeURIComponent(key) : "";
    return "policy-detail.html?policy=" + encodeURIComponent(policyId) + "&tab=" + tab + extra + (table ? "#pas-" + table : "");
  };
  /* The version in force today, or the latest one when today is outside every term. */
  PAS.currentVersion = function (p) {
    var v = PAS.versionAt(p, todayISO());
    if (v) return v;
    var cur = (p.versions || []).filter(function (x) { return !x.supersededAt; });
    cur.sort(function (a, b) { return a.effectiveFrom < b.effectiveFrom ? -1 : 1; });
    return cur[cur.length - 1] || null;
  };
  /* The version a transaction opened (current if it still is, else the latest it ever opened). */
  PAS.versionOfTxn = function (p, txnId) {
    var mine = (p.versions || []).filter(function (v) { return v.transactionId === txnId; });
    return mine.filter(function (v) { return !v.supersededAt; }).pop() || mine.pop() || null;
  };
  /* Applying a change effective on this date would supersede these current versions: the one it
     falls inside, and every later one in the same term. Used to warn before an out-of-sequence
     approval. */
  PAS.versionsAffectedBy = function (p, effectiveDate) {
    return (p.versions || []).filter(function (v) {
      return v.termNumber === p.termNumber && !v.supersededAt && v.effectiveTo > effectiveDate;
    }).sort(function (a, b) { return a.effectiveFrom < b.effectiveFrom ? -1 : 1; });
  };
  PAS.bindRequestOf = function (p) {
    var b = PAS.policyRecord(p).bind_request;
    return b ? { bindRequestId: b.bind_request_id, quoteVersionId: b.quote_version_id, requestedBy: b.requested_by, requestedAt: b.requested_at, authorityCheckResult: b.authority_check_result, status: b.status } : null;
  };
  PAS.quoteOf = function (p) {
    var ids = quoteIds(p);
    return { quoteId: ids.quoteId, quoteNo: ids.quoteNo, quoteVersionId: ids.versionId };
  };
  /* The renewal case for one Renewal ledger row. */
  PAS.renewalCaseOf = function (p, renewalTxnId) {
    var c = PAS.policyRecord(p).renewal_cases.find(function (x) { return x.renewal_case_id === "RNC-" + renewalTxnId; });
    return c ? { renewalCaseId: c.renewal_case_id, expiringTermId: c.expiring_policy_term_id, renewalTermId: c.renewal_policy_term_id, targetOfferDate: c.target_offer_date, nonrenewalNoticeDue: c.nonrenewal_notice_due_date, status: c.status, renewalQuoteVersionId: "QTE-" + renewalTxnId + "-V1" } : null;
  };

})(window);
