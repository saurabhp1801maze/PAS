/* The PAS schema of the Veridex One L3 v4.9 ERD — Module 9 (Quote & bind), Module 10 (Policy
   administration) and Module 27 (Renewal) — on top of the prototype's policy record.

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
   renewal_case, renewal_decision) is a pure function of the stored record, so it can never drift
   from it. PAS.pasRecordTables returns them all. */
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
    Transfer: function (s, h) { if (h.meta && h.meta.newHolder) s.holder = h.meta.newHolder; },
    Cancellation: function (s) { s.status = "Cancelled"; },
    Reinstatement: function (s) { s.status = "Active"; },
  };
  function effectFor(h) {
    if (h.meta && h.meta.reversal) return h.type === "Cancellation" ? EFFECTS.Reinstatement : null;
    if (h.status !== "Completed" && h.status !== "Reversed") return null;
    return EFFECTS[h.type] || null;
  }
  function undo(s, h) {
    if (h.meta && h.meta.reversal) return;
    if (h.type === "Endorsement") s.premium -= num(h.meta && h.meta.premiumImpact);
    if (h.type === "Audit") s.premium -= num(h.meta && h.meta.premiumDelta);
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
      var first = decided ? "Pending" : (h.status === "Reversed" ? "Completed" : h.status);
      statusRows.push({ statusHistoryId: h.id + "-S1", transactionId: h.id, fromStatus: null, toStatus: first, changedAt: h.recordedAt || (h.date + "T12:00:00.000Z"), changedBy: h.user || null, reason: null, backfilled: true });
      var n = 2;
      if (decided && h.status !== "Pending") {
        var finalDecided = h.status === "Reversed" ? "Completed" : h.status;
        statusRows.push({ statusHistoryId: h.id + "-S" + (n++), transactionId: h.id, fromStatus: "Pending", toStatus: finalDecided, changedAt: decidedAt(h), changedBy: h.approvedBy || h.user || null, reason: (h.meta && h.meta.lastDecision && h.meta.lastDecision.comment) || null, backfilled: true });
      }
      if (h.status === "Reversed") {
        var undoer = (p.history || []).find(function (r) { return r.meta && (r.meta.reversal && r.title === "Reversal of " + h.title || r.meta.targetTxnId === h.id); });
        statusRows.push({ statusHistoryId: h.id + "-S" + n, transactionId: h.id, fromStatus: "Completed", toStatus: "Reversed", changedAt: undoer ? decidedAt(undoer) : decidedAt(h), changedBy: undoer ? (undoer.approvedBy || undoer.user) : null, reason: null, backfilled: true });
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

  /* Read path: every policy carries the recorded tables. */
  var _ensure = PAS.ensurePolicyStructure;
  PAS.ensurePolicyStructure = function (p) {
    _ensure(p);
    if (!p.versions || !p.txnStatusHistory || !p.txnChanges) backfill(p);
    if (!p.conditions) p.conditions = [];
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
      evidence: null, verifiedBy: null, satisfiedAt: null,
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
  PAS.satisfyPolicyCondition = function (policyId, conditionId, evidence) {
    return patchCondition(policyId, conditionId, function (c) {
      if (c.status !== "open") return "Only an open condition can be satisfied.";
      if (!String(evidence || "").trim()) return "Say what evidence satisfies it.";
      return Object.assign(c, { status: "satisfied", evidence: String(evidence).trim(), verifiedBy: PAS.actorName(), satisfiedAt: new Date().toISOString() });
    }, "condition.satisfy");
  };
  PAS.waivePolicyCondition = function (policyId, conditionId, reason) {
    return patchCondition(policyId, conditionId, function (c) {
      if (c.status !== "open") return "Only an open condition can be waived.";
      if (!String(reason || "").trim()) return "Give a reason for the waiver.";
      return Object.assign(c, { status: "waived", waivedBy: PAS.actorName(), waivedAt: new Date().toISOString(), waiverReason: String(reason).trim() });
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
    if (h.meta && h.meta.reversal) return "reverse";
    switch (h.type) {
      case "Issuance": return "new";
      case "Renewal": return h.status === "Completed" ? "renew" : null;
      case "Endorsement": case "Transfer": case "Split": case "Merge": return "endorse";
      case "Cancellation": case "Lapse": case "Rewrite": return "cancel";
      case "Reinstatement": return "reinstate";
      case "Audit": return "audit";
      case "Reissue": return "correct";
      case "Rescind": {
        var target = (p.history || []).find(function (t) { return t.id === (h.meta && h.meta.targetTxnId); });
        return target && target.type === "Cancellation" ? "rescind_cancellation" : "reverse";
      }
      default: return null;
    }
  }
  function reasonCode(h) {
    var m = h.meta || {};
    if (m.reversal) return "reversal";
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
  function reversedTxnId(p, h) {
    if (h.reversesTransactionId) return h.reversesTransactionId;
    if (h.meta && h.meta.targetTxnId) return h.meta.targetTxnId;
    if (h.meta && h.meta.reversal) {
      var m = /#(\d+)/.exec(h.detail || "");
      var orig = m && (p.history || []).find(function (o) { return o.seq === Number(m[1]); });
      return orig ? orig.id : null;
    }
    return null;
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
        reversesTransactionId: reversedTxnId(p, h),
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

  /* ================= table assembly ================= */
  function yes(b) { return b ? "Yes" : "No"; }
  function dash(v) { return v == null || v === "" ? "—" : String(v); }
  function amt(v) { return v == null ? "—" : money(v); }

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

  function parseAmount(v) {
    if (typeof v === "number") return v;
    var s = String(v == null ? "" : v).replace(/[^0-9.]/g, "");
    return s ? Number(s) : null;
  }

  /* Returns [{ name, module, kind, note, columns, rows }] — every PAS table for one policy. kind
     is "Recorded" (written when changes are saved) or "Derived" (built from stored data). */
  PAS.pasRecordTables = function (p) {
    var tables = [];
    function add(name, module, kind, note, columns, rows) { tables.push({ name: name, module: module, kind: kind, note: note, columns: columns, rows: rows }); }
    var currentVersions = (p.versions || []).filter(function (v) { return !v.supersededAt; });
    var ids = quoteIds(p);
    var txns = PAS.policyTransactions(p);
    var onPolicy = ON_POLICY[p.status] || (p.versions || []).length > 0;

    /* ---- Module 10 ---- */
    add("policy", "Module 10, p.14", "Derived", "The policy header.",
      ["policy_number", "account (named insured party)", "product", "carrier_party", "administering MGA", "currency", "status"],
      [[p.id, dash(partyIdOf(p.holder)), p.product, dash(partyIdOf(p.carrier)), dash(p.mga), "USD", p.status]]);

    add("policy_term", "Module 10, p.14", "Recorded", "One row per term, each pointing back at the term it renewed.",
      ["policy_term_id", "prior_term_id", "term_no", "effective_from", "effective_to", "premium", "status"],
      (p.terms || []).map(function (t) { return [t.termId, dash(t.priorTermId), t.termNumber, t.effectiveDate, t.expirationDate, t.premium == null ? "Not recorded" : money(t.premium), t.status]; }));

    add("policy_transaction", "Module 10, p.14", "Derived", "Changes to the policy itself. Submission, underwriting, bind and service rows are not listed here.",
      ["policy_transaction_id", "term", "transaction_type", "transaction_reason_code", "effective_date", "transaction_date", "status", "is_out_of_sequence", "reverses_transaction_id", "supersedes_transaction_id", "bind_request_id", "source_quote_version_id"],
      txns.map(function (t) { return [t.policyTransactionId, t.policyTermId, t.transactionType, t.transactionReasonCode, t.effectiveDate, t.transactionDate, t.status, yes(t.isOutOfSequence), dash(t.reversesTransactionId), dash(t.supersedesTransactionId), dash(t.bindRequestId), dash(t.sourceQuoteVersionId)]; }));

    add("policy_version", "Module 10, p.14", "Recorded", "Each version has two sets of dates: when its cover applies, and when it was recorded or replaced. A backdated change replaces later versions instead of editing them.",
      ["policy_version_id", "term", "transaction", "effective_from", "effective_to", "recorded_at", "superseded_at", "premium", "named insured", "status", "out of sequence", "snapshot_hash"],
      (p.versions || []).slice().sort(function (a, b) { return a.versionNo - b.versionNo; }).map(function (v) {
        return [v.policyVersionId + (v.backfilled ? " (rebuilt)" : ""), v.policyTermId, dash(v.transactionId), v.effectiveFrom, v.effectiveTo, String(v.recordedAt).slice(0, 19).replace("T", " "), v.supersededAt ? String(v.supersededAt).slice(0, 19).replace("T", " ") : "current", amt(v.snapshot.premium), v.snapshot.holder, v.snapshot.status, yes(v.isOutOfSequence), v.snapshotHash];
      }));

    var partyRows = [];
    currentVersions.forEach(function (v) {
      partiesOfSnapshot(v.snapshot).forEach(function (pt) { partyRows.push([v.policyVersionId, partyIdOf(pt.name), pt.role, pt.name, "—"]); });
    });
    add("policy_party", "Module 10, p.14", "Derived", "Parties on each current version. No mailing addresses are held yet.",
      ["policy_version_id", "party_id", "role_type", "name", "mailing_address_id"], partyRows);

    var lineRows = [], coverageRows = [];
    currentVersions.forEach(function (v) {
      var view = Object.assign({}, p, { premium: v.snapshot.premium == null ? 0 : v.snapshot.premium });
      var lob = (p.quote && p.quote.quote && p.quote.quote.lob) || p.product;
      lineRows.push([v.policyVersionId + "-L1", v.policyVersionId, lob, amt(v.snapshot.premium), "USD"]);
      PAS.coverageBreakdown(view).forEach(function (c, i) {
        coverageRows.push([v.policyVersionId + "-COV" + (i + 1), v.policyVersionId, v.policyVersionId + "-L1", c.name, amt(c.premium)]);
      });
    });
    add("policy_line", "Module 10, p.14", "Derived", "One line of business per version; every product in this book is single-line.",
      ["policy_line_id", "policy_version_id", "lob", "annual_premium", "currency"], lineRows);
    add("policy_coverage", "Module 10, p.14", "Derived", "Coverages per version, from the imported quote or the product's coverage split.",
      ["policy_coverage_id", "policy_version_id", "policy_line_id", "coverage", "annual_premium"], coverageRows);

    var issueTxn = txns.find(function (t) { return t.transactionType === "new"; });
    add("policy_charge", "Module 10, p.14", "Derived", "Fees and taxes, kept apart from premium. Only policies with an imported quote carry charges.",
      ["policy_charge_id", "policy_transaction_id", "charge_type", "name", "jurisdiction", "payable_to", "amount", "is_refundable"],
      chargesOf(p).map(function (c, i) { return [p.id + "-CHG" + (i + 1), issueTxn ? issueTxn.policyTransactionId : "—", c.chargeType, c.name, dash(p.state), c.payableTo, money(c.amount), yes(c.isRefundable)]; }));

    var formRows = [];
    (p.documents || []).filter(function (d) { return /Schedule|Certificate|Policy Document|Notice|DNOC/.test(d.type); }).forEach(function (d) {
      var v = PAS.versionAt(p, String(d.generatedAt || todayISO()).slice(0, 10)) || currentVersions[currentVersions.length - 1];
      formRows.push([d.id, v ? v.policyVersionId : "—", d.name, "Edition " + d.version, d.id]);
    });
    if (onPolicy) {
      var clauses = PAS.getTerms(p.product);
      if (clauses.length) {
        var edited = clauses.filter(function (c) { return c.edited; }).length;
        formRows.push([p.id + "-WORDING", currentVersions.length ? currentVersions[currentVersions.length - 1].policyVersionId : "—", "Policy wording — " + p.product + " (" + clauses.length + " clauses)", edited ? "Edited (" + edited + " clauses changed)" : "Standard", "—"]);
      }
    }
    add("policy_form", "Module 10, p.14", "Derived", "Forms and documents attached to the policy, placed on the version current when each was produced.",
      ["policy_form_id", "policy_version_id", "form", "edition", "document_id"], formRows);

    var premRows = [];
    var termEndOf = function (termNo) { var t = (p.terms || []).find(function (x) { return x.termNumber === termNo; }); return t ? t.expirationDate : p.expirationDate; };
    txns.forEach(function (t) {
      var h = (p.history || []).find(function (x) { return x.id === t.policyTransactionId; });
      if (!h || (h.status !== "Completed" && h.status !== "Reversed")) return;
      var termNo = Number(String(t.policyTermId).split("-T").pop());
      var change = null;
      if (t.transactionType === "new") change = firstTermPremium(p);
      else if (t.transactionType === "renew") change = num(h.meta && h.meta.newPremium);
      else if (h.type === "Endorsement") change = num(h.meta && h.meta.premiumImpact);
      else if (h.type === "Audit") change = num(h.meta && h.meta.premiumDelta);
      else if (h.type === "Cancellation" && !(h.meta && h.meta.reversal)) change = -num(h.meta && h.meta.refund);
      if (change == null) return;
      premRows.push([t.policyTransactionId + "-WP", t.policyTransactionId, t.transactionType, money(change), t.effectiveDate, termEndOf(termNo)]);
    });
    add("policy_transaction_premium", "Module 10, p.14", "Derived", "Written premium change per transaction. A cancellation's change is the premium returned.",
      ["txn_premium_id", "policy_transaction_id", "type", "written_premium_change", "earning_start", "earning_end"], premRows);

    var earnedRows = [];
    var liveTerm = (p.terms || [])[(p.terms || []).length - 1];
    if (onPolicy && liveTerm && liveTerm.premium != null) {
      var cancelled = (p.history || []).filter(function (h) { return h.type === "Cancellation" && h.status === "Completed"; }).pop();
      var stop = p.status === "Cancelled" && cancelled ? cancelled.date : liveTerm.expirationDate;
      var upTo = todayISO() < stop ? todayISO() : stop;
      var termDays = Math.max(1, daysBetween(liveTerm.effectiveDate, liveTerm.expirationDate));
      var coverages = PAS.coverageBreakdown(Object.assign({}, p, { premium: liveTerm.premium }));
      if (upTo > liveTerm.effectiveDate) {
        monthsBetween(liveTerm.effectiveDate, upTo).forEach(function (ym) {
          var end = monthEnd(ym) < upTo ? monthEnd(ym) : upTo;
          var elapsed = Math.max(0, daysBetween(liveTerm.effectiveDate, addDays(end, 1)));
          coverages.forEach(function (c) {
            var earned = Math.round(c.premium * Math.min(1, elapsed / termDays));
            earnedRows.push([liveTerm.termId + "-" + ym + "-" + c.name, c.name, ym, money(earned), money(c.premium - earned)]);
          });
        });
      }
    }
    add("earned_premium", "Module 10, p.14", "Derived", "Live term, per coverage and calendar month (the fiscal period), pro rata by day. Earning stops at a cancellation date.",
      ["earned_premium_id", "coverage", "fiscal_period", "earned_to_date", "unearned"], earnedRows);

    add("policy_condition", "Module 10, p.14", "Recorded", "Post-bind conditions on the term, tracked to satisfied, waived or breached.",
      ["policy_condition_id", "term", "type", "condition", "due", "consequence", "status", "evidence / waiver reason", "by", "when"],
      (p.conditions || []).map(function (c) {
        var when = c.satisfiedAt || c.waivedAt || c.createdAt;
        return [c.policyConditionId, c.policyTermId, c.conditionType, c.conditionText, c.dueDate, c.consequence, c.status, dash(c.waiverReason || c.evidence), dash(c.waivedBy || c.verifiedBy || c.createdBy), String(when || "").slice(0, 10)];
      }));

    var bucketRows = [];
    (p.terms || []).forEach(function (t) {
      var limit = parseAmount(p.sumInsured);
      var paid = 0;
      (p.claims || []).forEach(function (c) {
        if (c.termNumber !== t.termNumber) return;
        (c.movements || []).forEach(function (m) { if (m.kind === "payment") paid += m.amount; });
      });
      bucketRows.push([t.termId + "-AGG", t.termId, "aggregate", "per_term", limit == null ? "Not stated as an amount" : money(limit), money(paid), limit == null ? "—" : money(Math.max(0, limit - paid))]);
    });
    add("policy_limit_bucket", "Module 10, p.14", "Derived", "One aggregate limit per term (the sum insured), eroded by claim payments on losses in that term.",
      ["limit_bucket_id", "policy_term_id", "limit_type", "limit_basis", "limit_amount", "eroded_by_payments", "available"], bucketRows);

    var cancelRows = [], endorseRows = [], reinstateRows = [], auditRows = [];
    (p.history || []).forEach(function (h) {
      var m = h.meta || {};
      if (m.reversal) return;
      if (h.type === "Cancellation") {
        var termRow = PAS.termOnDate(p, h.date) || liveTerm;
        var view = Object.assign({}, p, termRow ? { effectiveDate: termRow.effectiveDate, expirationDate: termRow.expirationDate, premium: termRow.premium == null ? p.premium : termRow.premium } : {});
        var cq = PAS.cancelQuote(view, m.reason || "Insured Request", m.initiatedBy || "Insured", h.date, { typeOverride: m.cancelType || m.typeOverride, dnocServedOn: m.dnocServedOn });
        var refund = h.status === "Completed" && typeof m.refund === "number" ? m.refund : Math.round(cq.refund);
        cancelRows.push([h.id + "-CAN", h.id, h.status, cq.type, m.initiatedBy || "—", dash(m.dnocServedOn), h.date, money(view.premium - cq.gross), money(cq.gross), money(cq.penalty), money(0), money(refund)]);
      }
      if (h.type === "Endorsement" || h.type === "Transfer") {
        endorseRows.push([h.id + "-END", h.id, h.status, h.type === "Transfer" ? "change_named_insured" : (m.changeType || "other"), dash(m.submittedOn), dash(m.initiatedBy)]);
      }
      if (h.type === "Reinstatement") {
        var cancelBefore = (p.history || []).filter(function (c) { return c.type === "Cancellation" && c.status !== "Rejected" && c.seq < h.seq; }).pop();
        var gap = num(m.gapDays);
        reinstateRows.push([h.id + "-REI", h.id, h.status, cancelBefore ? cancelBefore.id : "—", yes(gap > 0), gap > 0 && cancelBefore ? cancelBefore.date : "—", gap > 0 && cancelBefore ? addDays(cancelBefore.date, gap) : "—", m.outstanding != null ? money(m.outstanding) : "—"]);
      }
      if (h.type === "Audit") {
        var ch = (p.txnChanges || []).find(function (c) { return c.transactionId === h.id && c.fieldPath === "premium"; });
        var deposit = ch ? num(ch.oldValue) : num(p.premium);
        var delta = num(m.premiumDelta);
        auditRows.push([h.id + "-AUD", h.id, m.auditType || "final", m.method || "—", liveTerm ? liveTerm.effectiveDate : "—", liveTerm ? liveTerm.expirationDate : "—", money(deposit), money(deposit + delta), money(delta), h.status]);
      }
    });
    add("policy_cancellation", "Module 10, p.14", "Derived", "Cancellation detail, computed with the same calculation the cancellation desk uses.",
      ["cancellation_id", "policy_transaction_id", "status", "cancellation_type", "initiated_by", "notice_sent_date", "effective_date", "earned_premium", "return_before_penalty", "short_rate_penalty", "fees_retained", "net_refund"], cancelRows);
    add("policy_endorsement", "Module 10, p.14", "Derived", "Endorsement detail. A transfer of named insured is recorded as an endorsement.",
      ["endorsement_id", "policy_transaction_id", "status", "endorsement_type", "requested_date", "requested_by"], endorseRows);
    add("policy_reinstatement", "Module 10, p.14", "Derived", "Reinstatement detail, linked to the cancellation it reverses.",
      ["reinstatement_id", "policy_transaction_id", "status", "cancelled_transaction_id", "has_lapse", "lapse_from", "lapse_to", "outstanding_premium_collected"], reinstateRows);
    add("policy_premium_audit", "Module 10, p.14", "Derived", "From premium audits logged on the Advanced admin page. Reported and audited payroll or sales lines are not held — no product in this book is rated on them.",
      ["premium_audit_id", "policy_transaction_id", "audit_type", "audit_method", "period_start", "period_end", "deposit_premium", "final_earned_premium", "premium_difference", "status"], auditRows);

    add("policy_transaction_change", "Module 10, p.14", "Recorded", "Every field a transaction changed, old and new value, and what it affects downstream.",
      ["change_id", "policy_transaction_id", "field", "old_value", "new_value", "rating", "uw", "forms", "billing", "recorded_at"],
      (p.txnChanges || []).map(function (c) {
        return [c.changeId + (c.backfilled ? " (rebuilt)" : ""), dash(c.transactionId), c.fieldPath, dash(typeof c.oldValue === "object" ? JSON.stringify(c.oldValue) : c.oldValue), dash(typeof c.newValue === "object" ? JSON.stringify(c.newValue) : c.newValue), yes(c.ratingImpact), yes(c.uwImpact), yes(c.formsImpact), yes(c.billingImpact), String(c.recordedAt).slice(0, 19).replace("T", " ")];
      }));

    add("policy_transaction_status_history", "Module 10, p.14", "Recorded", "Append-only. One row per status a ledger row moved through.",
      ["status_history_id", "policy_transaction_id", "from_status", "to_status", "changed_at", "changed_by", "reason"],
      (p.txnStatusHistory || []).map(function (r) { return [r.statusHistoryId + (r.backfilled ? " (rebuilt)" : ""), r.transactionId, dash(r.fromStatus), r.toStatus, String(r.changedAt).slice(0, 19).replace("T", " "), dash(r.changedBy), dash(r.reason)]; }));

    /* ---- Module 9 ---- */
    var iqm = p.quote && p.quote.issuedQuoteMeta;
    var q = (p.quote && p.quote.quote) || {};
    var charges = chargesOf(p);
    var chargesTotal = charges.reduce(function (s, c) { return s + c.amount; }, 0);
    var renewals = (p.history || []).filter(function (h) { return h.type === "Renewal" && !(h.meta && h.meta.renewalNotice) && !(h.meta && h.meta.reversal); });
    var quoteRows = [[ids.quoteId, ids.quoteNo, "new_business", dash(p.carrier), "—", p.status === "Declined" ? "declined" : (bindRequestId(p) ? "bound" : "open")]];
    renewals.forEach(function (h) {
      quoteRows.push(["QTE-" + h.id, "R-" + h.id, "renewal", dash(p.carrier), "RNC-" + h.id, h.status === "Completed" ? "bound" : h.status === "Rejected" ? "declined" : "open"]);
    });
    add("quote", "Module 9, p.13", "Derived", p.quote ? "From the imported quote." : "No quote was imported for this policy; the new-business quote is rebuilt from the submission. Each renewal offer is its own quote.",
      ["quote_id", "quote_no", "quote_type", "carrier", "renewal_case_id", "status"], quoteRows);

    var t1 = (p.terms || [])[0] || { effectiveDate: p.effectiveDate, expirationDate: p.expirationDate };
    var revisions = quoteRevisions(p);
    var openStatus = bindRequestId(p) ? "bound" : (p.status === "Declined" ? "declined" : "open");
    var v1Premium = revisions.length ? revisions[0].meta.quoteRevision.previousPremium : (p.quote ? num(q.finalPremium) - chargesTotal : firstTermPremium(p));
    var qvRows = [[ids.firstVersionId, ids.quoteId, 1, t1.effectiveDate, t1.expirationDate, money(v1Premium), money(chargesTotal), dash(q.ratingVersion), iqm && iqm.quoteDate ? addDays(iqm.quoteDate, 30) : "—", revisions.length ? "superseded" : openStatus]];
    revisions.forEach(function (h, i) {
      var r = h.meta.quoteRevision;
      var last = i === revisions.length - 1;
      qvRows.push(["QTE-" + p.id + "-V" + r.versionNo, ids.quoteId, r.versionNo, t1.effectiveDate, t1.expirationDate, money(r.newPremium), money(chargesTotal), dash(q.ratingVersion), addDays(h.date, 30), last ? openStatus : "superseded"]);
    });
    renewals.forEach(function (h) {
      var expiring = (p.terms || []).find(function (t) { return t.expirationDate === h.date; });
      qvRows.push(["QTE-" + h.id + "-V1", "QTE-" + h.id, 1, h.date, PAS.addYears(h.date, 1), h.meta && h.meta.newPremium != null ? money(h.meta.newPremium) : (expiring && expiring.premium != null ? money(expiring.premium) + " (expiring)" : "—"), "—", "—", addDays(h.date, -1), h.status === "Completed" ? "bound" : h.status === "Rejected" ? "declined" : "open"]);
    });
    add("quote_version", "Module 9, p.13", "Derived", "Every revision of the offer is a new version; the latest is the one bound. Premium is shown before fees and taxes. Each version is valid for 30 days from its date.",
      ["quote_version_id", "quote_id", "version_no", "effective_date", "expiration_date", "total_premium", "total_charges", "rating_version", "valid_until", "status"], qvRows);

    var lob = q.lob || p.product;
    var basePremium = p.quote ? num(q.coveragePremium) : firstTermPremium(p);
    add("quote_line", "Module 9, p.13", "Derived", "One line of business on the new-business quote.",
      ["quote_line_id", "quote_version_id", "lob", "line_premium"], [[ids.versionId + "-L1", ids.versionId, lob, money(basePremium)]]);
    var quoteCovs = p.quote && p.quote.coverages && p.quote.coverages.length
      ? p.quote.coverages.map(function (c) { return { name: c.name, premium: num(c.subtotal) }; })
      : PAS.coverageBreakdown(Object.assign({}, p, { premium: basePremium || 0 }));
    add("quote_coverage", "Module 9, p.13", "Derived", "Coverages quoted.",
      ["quote_coverage_id", "quote_version_id", "quote_line_id", "coverage", "premium"],
      quoteCovs.map(function (c, i) { return [ids.versionId + "-COV" + (i + 1), ids.versionId, ids.versionId + "-L1", c.name, money(c.premium)]; }));
    add("quote_charge", "Module 9, p.13", "Derived", "Fees and taxes on the quote, never mixed into premium.",
      ["quote_charge_id", "quote_version_id", "charge_type", "name", "jurisdiction", "payable_to", "amount"],
      charges.map(function (c, i) { return [ids.versionId + "-CHG" + (i + 1), ids.versionId, c.chargeType, c.name, dash(p.state || q.state), c.payableTo, money(c.amount)]; }));

    var subjectivities = (p.binder && p.binder.subjectivities) || [];
    add("quote_condition", "Module 9, p.13", "Derived", "A pre-bind subjectivity blocks issue until met or waived; a post-bind one is carried onto the policy as a condition at issue.",
      ["quote_condition_id", "quote_version_id", "condition_type", "condition", "requirement_stage", "blocks_bind", "due_date", "status", "waived_by", "waived_at", "waiver_reason"],
      subjectivities.map(function (s, i) {
        var stage = s.stage === "post_bind" ? "post_bind" : "pre_bind";
        return ["QTE-" + p.id + "-V1-QC" + (i + 1), ids.versionId, "document_requirement", s.label, stage, yes(PAS.subjectivityBlocksIssue(s)), dash(s.dueDate), s.met ? "satisfied" : s.waived ? "waived" : "open", dash(s.waivedBy), s.waivedAt ? String(s.waivedAt).slice(0, 10) : "—", dash(s.waiverReason)];
      }));

    var bindRows = [];
    if (bindRequestId(p)) {
      var uwApprove = (p.history || []).filter(function (h) { return h.type === "Underwriting" && /Approve/.test(h.title || ""); }).pop();
      var issue = (p.history || []).find(function (h) { return h.type === "Issuance"; });
      var anchor = uwApprove || issue;
      var referred = (p.history || []).some(function (h) { return h.type === "Underwriting" && /Refer/.test(h.title || ""); });
      var decision = PAS.underwritingDecision(Object.assign({}, p, { premium: firstTermPremium(p) }));
      var overAuthority = decision.failed.some(function (g) { return g.key === "authority"; });
      bindRows.push([bindRequestId(p), ids.versionId, anchor ? (anchor.approvedBy || anchor.user || "—") : "—", (p.binder && p.binder.boundOn) || (anchor ? String(decidedAt(anchor)).slice(0, 10) : "—"), t1.effectiveDate, referred || overAuthority ? "referred" : "within_authority", p.status === "Bound" ? "bound" : "issued"]);
    }
    add("bind_request", "Module 9, p.13", "Derived", "The bind and its authority check. A referral in underwriting, or a premium above the underwriting authority limit, marks it referred.",
      ["bind_request_id", "quote_version_id", "requested_by", "requested_at", "effective_date", "authority_check_result", "status"], bindRows);

    /* ---- Module 27 ---- */
    var notices = (p.history || []).filter(function (h) { return h.meta && h.meta.renewalNotice; });
    var caseRows = [], decisionRows = [];
    renewals.forEach(function (h) {
      var expiring = (p.terms || []).find(function (t) { return t.expirationDate === h.date; }) || (p.terms || []).find(function (t) { return t.termNumber === (h.termNumber || p.termNumber); });
      var expiringId = expiring ? expiring.termId : PAS.termIdOf(p.id, p.termNumber);
      var renewedId = h.status === "Completed" && expiring ? PAS.termIdOf(p.id, expiring.termNumber + 1) : null;
      var sentNotices = notices.filter(function (n) { return n.seq < h.seq || (h.status === "Pending"); });
      var insuredDeclined = h.status === "Rejected" && h.meta && h.meta.declinedBy === "insured";
      var status = h.status === "Completed" ? "accepted" : insuredDeclined ? "declined" : h.status === "Rejected" ? "nonrenewed" : h.status === "Reversed" ? "declined" : (sentNotices.length ? "offered" : "uw_review");
      var expiry = expiring ? expiring.expirationDate : h.date;
      caseRows.push(["RNC-" + h.id, expiringId, dash(renewedId), addDays(expiry, -PAS.RENEWAL_LEAD_DAYS), addDays(expiry, -PAS.RENEWAL_LEAD_DAYS), dash(h.approvedBy), status]);
      sentNotices.forEach(function (n) {
        decisionRows.push(["RND-" + n.id, "RNC-" + h.id, "QTE-" + h.id + "-V1", "offer_renewal", "Renewal notice sent", dash(n.user), String(decidedAt(n)).slice(0, 10), n.id]);
      });
      if (h.status === "Completed" || h.status === "Rejected") {
        var dec = (h.meta && h.meta.lastDecision) || {};
        decisionRows.push(["RND-" + h.id, "RNC-" + h.id, "QTE-" + h.id + "-V1", h.status === "Completed" ? "offer_renewal" : insuredDeclined ? "insured_declined_offer" : "nonrenew_by_insurer", h.status === "Completed" ? ("Insurer approved; bound into term " + (expiring ? expiring.termNumber + 1 : "—") + (dec.comment ? ". " + dec.comment : "")) : (dec.comment || "Declined"), dash(dec.user || h.approvedBy), String(decidedAt(h)).slice(0, 10), "—"]);
      }
    });
    add("renewal_case", "Module 27, p.31", "Derived", "One case per expiring term that entered renewal. Offer and non-renewal notice dates are " + PAS.RENEWAL_LEAD_DAYS + " days before expiry.",
      ["renewal_case_id", "expiring_policy_term_id", "renewal_policy_term_id", "target_offer_date", "nonrenewal_notice_due_date", "decided_by", "status"], caseRows);
    add("renewal_decision", "Module 27, p.31", "Derived", "Each decision in order. The prototype has no separate step where the insured accepts an offer, so an approved renewal is recorded as the insurer's offer, bound.",
      ["renewal_decision_id", "renewal_case_id", "quote_version_id", "decision_type", "reason", "decided_by", "decided_at", "notice"], decisionRows);

    return tables;
  };

  /* ================= shared vocabulary for every screen =================
     The ERD names and links every desk, ledger and directory uses, so a screen never invents its
     own word for a PAS record. */
  PAS.erdTxnTypeOf = erdTxnType;
  PAS.erdReasonCodeOf = reasonCode;
  PAS.ERD_TXN_TYPE_LABELS = {
    "new": "New business", renew: "Renewal", endorse: "Endorsement", cancel: "Cancellation", reinstate: "Reinstatement",
    audit: "Premium audit", reverse: "Reversal", correct: "Correction", rescind_cancellation: "Rescinded cancellation",
  };
  /* Where a ledger row lives in the ERD. Policy transactions are policy_transaction; the rest belong
     to the submission, underwriting, bind and servicing tables. */
  PAS.erdTableOfTxn = function (p, h) {
    if (erdTxnType(p, h)) return "policy_transaction";
    if (h.type === "Bind") return "bind_request";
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
  PAS.RECORD_TITLES = {
    policy: "Policy", policy_term: "Terms", policy_transaction: "Transactions", policy_version: "Versions",
    policy_party: "Parties", policy_line: "Lines of business", policy_coverage: "Coverages", policy_charge: "Fees and taxes",
    policy_form: "Forms and documents", policy_transaction_premium: "Written premium by transaction", earned_premium: "Earned premium",
    policy_condition: "Policy conditions", policy_limit_bucket: "Limits", policy_cancellation: "Cancellations",
    policy_endorsement: "Endorsements", policy_reinstatement: "Reinstatements", policy_premium_audit: "Premium audits",
    policy_transaction_change: "What each transaction changed", policy_transaction_status_history: "Transaction status history",
    quote: "Quotes", quote_version: "Quote versions", quote_line: "Quoted lines", quote_coverage: "Quoted coverages",
    quote_charge: "Quoted fees and taxes", quote_condition: "Subjectivities", bind_request: "Bind request",
    renewal_case: "Renewal cases", renewal_decision: "Renewal decisions",
  };
  PAS.RECORD_GROUPS = [
    ["Policy", ["policy", "policy_term", "policy_version", "policy_party", "policy_line", "policy_coverage", "policy_limit_bucket", "policy_charge", "policy_form", "policy_condition"]],
    ["Transactions", ["policy_transaction", "policy_endorsement", "policy_cancellation", "policy_reinstatement", "policy_premium_audit", "policy_transaction_change", "policy_transaction_status_history"]],
    ["Premium", ["policy_transaction_premium", "earned_premium"]],
    ["Quote and bind", ["quote", "quote_version", "quote_line", "quote_coverage", "quote_charge", "quote_condition", "bind_request"]],
    ["Renewal", ["renewal_case", "renewal_decision"]],
  ];
  var VALUE_WORDS = {
    "new": "New business", renew: "Renewal", endorse: "Endorsement", cancel: "Cancellation", reinstate: "Reinstatement",
    audit: "Premium audit", reverse: "Reversal", correct: "Correction", rescind_cancellation: "Rescinded cancellation",
    new_business: "New business", within_authority: "Within authority", uw_review: "Underwriting review",
    mga: "MGA", mga_fee: "MGA fee", uw: "Underwriting", lob: "Line of business", holder: "Named insured",
    sl_tax: "Surplus lines tax", per_term: "Per term", pre_bind: "Pre-bind", post_bind: "Post-bind",
    nonrenewed: "Non-renewed", nonrenew_by_insurer: "Non-renewed by insurer", offer_renewal: "Renewal offered",
    insured_declined_offer: "Insured declined offer", insured_accepted: "Insured accepted", change_named_insured: "Change of named insured",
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
    authority_check_result: "Authority check", cancelled_transaction_id: "Cancellation reversed", has_lapse: "Lapse",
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
     transfer as an endorsement, a rescind as a rescinded cancellation. */
  PAS.recordedAsLabel = function (p, h) {
    var t = erdTxnType(p, h);
    return t ? VALUE_WORDS[t] : null;
  };
  PAS.recordsHref = function (policyId, table) {
    return "policy-detail.html?policy=" + encodeURIComponent(policyId) + "&tab=records" + (table ? "#pas-" + table : "");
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
    var row = (PAS.pasRecordTables(p).find(function (t) { return t.name === "bind_request"; }) || { rows: [] }).rows[0];
    return row ? { bindRequestId: row[0], quoteVersionId: row[1], requestedBy: row[2], requestedAt: row[3], authorityCheckResult: row[5], status: row[6] } : null;
  };
  PAS.quoteOf = function (p) {
    var ids = quoteIds(p);
    return { quoteId: ids.quoteId, quoteNo: ids.quoteNo, quoteVersionId: ids.versionId };
  };
  /* The renewal case for one Renewal ledger row. */
  PAS.renewalCaseOf = function (p, renewalTxnId) {
    var t = PAS.pasRecordTables(p).find(function (x) { return x.name === "renewal_case"; });
    var row = t && t.rows.find(function (r) { return r[0] === "RNC-" + renewalTxnId; });
    return row ? { renewalCaseId: row[0], expiringTermId: row[1], renewalTermId: row[2] === "—" ? null : row[2], targetOfferDate: row[3], nonrenewalNoticeDue: row[4], status: row[6], renewalQuoteVersionId: "QTE-" + renewalTxnId + "-V1" } : null;
  };

  PAS.PAS_ERD_TABLE_NAMES = ["policy", "policy_term", "policy_transaction", "policy_version", "policy_party", "policy_line", "policy_coverage", "policy_charge", "policy_form", "policy_transaction_premium", "earned_premium", "policy_condition", "policy_limit_bucket", "policy_cancellation", "policy_endorsement", "policy_reinstatement", "policy_premium_audit", "policy_transaction_change", "policy_transaction_status_history", "quote", "quote_version", "quote_line", "quote_coverage", "quote_charge", "quote_condition", "bind_request", "renewal_case", "renewal_decision"];
})(window);
