/* PAS module extensions — industry-standard policy administration capabilities (sections A–K).
   Loaded after store.js; extends the PAS namespace without modifying the core seed/mutation port. */
(function (global) {
  "use strict";
  var PAS = global.PAS;
  if (!PAS) return;

  var uid = PAS.uid;
  var todayISO = PAS.todayISO;
  var addDays = PAS.addDays;
  var addYears = PAS.addYears;
  var daysBetween = PAS.daysBetween;
  var money = PAS.money;

  /* =============================================================================
     SECTION A — Advanced PAS transaction types
     ============================================================================= */
  PAS.ADVANCED_TXN_TYPES = {
    Rewrite: {
      label: "Rewrite", icon: "refresh-cw", tone: "blue",
      desc: "Replace the policy with a new contract while preserving continuity (new ID, linked ledger).",
      statuses: ["Active", "Cancelled", "Expired"],
    },
    Reissue: {
      label: "Reissue", icon: "stamp", tone: "indigo",
      desc: "Regenerate policy documents without changing coverage terms.",
      statuses: ["Active"],
    },
    Audit: {
      label: "Premium audit", icon: "clipboard-check", tone: "amber",
      desc: "Record a mid-term premium adjustment on the policy (amount supplied by Rating module).",
      statuses: ["Active"],
    },
    Lapse: {
      label: "Lapse", icon: "ban", tone: "red",
      desc: "Admin status change when a policy expires unpaid or binder expires.",
      statuses: ["Bound", "Active"],
    },
    Split: {
      label: "Policy split", icon: "git-branch", tone: "green",
      desc: "Divide one policy into two separate policies (corporate restructuring).",
      statuses: ["Active"],
    },
    Merge: {
      label: "Policy merge", icon: "layers", tone: "green",
      desc: "Combine two policies into one while preserving ledger history.",
      statuses: ["Active"],
    },
  };

  Object.keys(PAS.ADVANCED_TXN_TYPES).forEach(function (k) {
    PAS.MODULE_TONE[k] = PAS.ADVANCED_TXN_TYPES[k].tone;
    PAS.MODULE_ICON[k] = PAS.ADVANCED_TXN_TYPES[k].icon;
    PAS.TYPE_TO_DESK[k] = "advanced-desk";
  });
  PAS.DETAIL_URL_OF["advanced-desk"] = "advanced-admin-decision.html";
  PAS.DESK_URL_OF["advanced-desk"] = "advanced-admin.html";

  PAS.EVENT_FOR["/rewrites"] = "policyRewritten";
  PAS.EVENT_FOR["/reissues"] = "policyReissued";
  PAS.EVENT_FOR["/audits"] = "premiumAudited";
  PAS.EVENT_FOR["/lapses"] = "policyLapsed";
  PAS.EVENT_FOR["/splits"] = "policySplit";
  PAS.EVENT_FOR["/merges"] = "policyMerged";
  PAS.CONSUMERS.policyRewritten = ["Billing", "Documents", "Reinsurance"];
  PAS.CONSUMERS.policyReissued = ["Documents"];
  PAS.CONSUMERS.premiumAudited = ["Billing"];
  PAS.CONSUMERS.policyLapsed = ["Billing", "CRM"];
  PAS.CONSUMERS.policySplit = ["Billing", "Documents"];
  PAS.CONSUMERS.policyMerged = ["Billing", "Documents"];


  function endorsementOrderingWarning(policy, effectiveDate) {
    var pending = policy.history.filter(function (h) {
      return h.status === "Pending" && (h.type === "Endorsement" || PAS.ADVANCED_TXN_TYPES[h.type]);
    });
    var later = policy.history.filter(function (h) {
      return h.status === "Completed" && h.date > effectiveDate;
    });
    return {
      outOfSequence: later.length > 0,
      futureDated: effectiveDate > todayISO(),
      pendingCount: pending.length,
      warning: later.length > 0 ? ("A completed transaction exists after " + effectiveDate + " — out-of-sequence processing required.") : null,
    };
  }
  PAS.endorsementOrderingWarning = endorsementOrderingWarning;

  PAS.raiseAdvancedTxn = function (policyId, type, meta) {
    var spec = PAS.ADVANCED_TXN_TYPES[type];
    if (!spec) return null;
    var policies = PAS.getPolicies();
    var p = policies.find(function (x) { return x.id === policyId; });
    if (!p || spec.statuses.indexOf(p.status) === -1) return null;
    return PAS._patchPolicy(policyId, function (pol) {
      var effDate = meta.effectiveDate || todayISO();
      var titles = {
        Rewrite: "Rewrite requested — awaiting decision",
        Reissue: "Reissue requested — awaiting decision",
        Audit: "Premium audit requested — awaiting decision",
        Lapse: "Lapse requested — awaiting decision",
        Split: "Policy split requested — awaiting decision",
        Merge: "Policy merge requested — awaiting decision",
      };
      return PAS._pushTxn(pol, {
        date: effDate, type: type, status: "Pending",
        title: titles[type] || (type + " requested"),
        detail: (meta.requestNote || "") + (meta.targetTxnId ? (" Targets txn #" + meta.targetTxnSeq + ".") : ""),
        meta: Object.assign({ initiatedBy: meta.initiatedBy || "Underwriter", channel: meta.channel || "Internal review", submittedOn: todayISO() }, meta),
      });
    });
  };

  PAS.decideAdvancedTxn = function (policyId, txnId, approve) {
    return PAS._patchPolicy(policyId, function (p) {
      var txn = p.history.find(function (h) { return h.id === txnId; });
      if (!txn || txn.status !== "Pending") return p;
      var type = txn.type;
      var meta = txn.meta || {};
      var history = p.history.map(function (h) {
        if (h.id !== txnId) return h;
        return Object.assign({}, h, {
          status: approve ? "Completed" : "Rejected",
          approvedBy: PAS.getPasAdminIdentity(),
          title: approve ? (type + " approved") : (type + " declined"),
          detail: approve ? (h.detail + " Approved and applied to the policy record.") : (h.detail + " Declined — policy unchanged."),
        });
      });
      if (!approve) return Object.assign({}, p, { history: history });

      var next = Object.assign({}, p, { history: history });
      if (type === "Rewrite") {
        var newId = uid("POL");
        var rewritten = Object.assign({}, next, {
          id: newId, status: "Active",
          history: next.history.concat([{
            id: uid("TXN"), seq: next.history.length + 1, date: todayISO(), recordedAt: new Date().toISOString(),
            status: "Completed", user: PAS.getPasAdminIdentity(), type: "Rewrite",
            title: "Rewrite completed — new policy " + newId,
            detail: "Replaced " + policyId + ". Continuity link preserved in meta.",
            meta: { previousPolicyId: policyId, newPolicyId: newId },
          }]),
          relatedPolicies: (next.relatedPolicies || []).concat([policyId]),
        });
        PAS._addPolicyToBook(rewritten);
        return Object.assign({}, next, { status: "Expired", relatedPolicies: (next.relatedPolicies || []).concat([newId]) });
      }
      if (type === "Reissue") {
        var ver = ((next.documents || []).filter(function (d) { return d.name === "Policy schedule"; }).length) + 1;
        return Object.assign({}, next, {
          documents: (next.documents || []).concat([
            PAS._docRecord("Policy schedule", "Schedule", ver, txnId),
            PAS._docRecord("Certificate of insurance", "Certificate", ver, txnId),
          ]),
        });
      }
      if (type === "Audit") {
        var delta = Number(meta.premiumDelta) || 0;
        return Object.assign({}, next, { premium: next.premium + delta });
      }
      if (type === "Lapse") {
        return Object.assign({}, next, { status: meta.lapseType === "binder" ? "Expired" : "Expired" });
      }
      if (type === "Split" && meta.newHolder) {
        var splitId = uid("POL");
        var splitPol = Object.assign({}, next, {
          id: splitId, holder: meta.newHolder, premium: Math.round(next.premium * (meta.splitPct || 0.5)),
          history: [{ id: uid("TXN"), seq: 1, date: todayISO(), recordedAt: new Date().toISOString(), status: "Completed", user: PAS.getPasAdminIdentity(), type: "Split", title: "Split from " + policyId, detail: "Created from parent policy split.", meta: { parentPolicyId: policyId } }],
          relatedPolicies: [policyId],
        });
        PAS._addPolicyToBook(splitPol);
        return Object.assign({}, next, {
          premium: next.premium - splitPol.premium,
          relatedPolicies: (next.relatedPolicies || []).concat([splitId]),
        });
      }
      if (type === "Merge" && meta.mergePolicyId) {
        var other = PAS.getPolicy(meta.mergePolicyId);
        if (other) {
          return Object.assign({}, next, {
            premium: next.premium + other.premium,
            history: next.history.concat(other.history.map(function (h, i) {
              return Object.assign({}, h, { seq: next.history.length + i + 1, title: "[Merged " + other.id + "] " + h.title, meta: Object.assign({}, h.meta, { mergedFrom: other.id }) });
            })),
            relatedPolicies: (next.relatedPolicies || []).concat([other.id]),
          });
        }
      }
      return next;
    });
  };

  PAS.raiseEndorsement = function (policyId, meta) {
    var effDate = meta.effectiveDate || todayISO();
    var ordering = endorsementOrderingWarning(PAS.getPolicy(policyId), effDate);
    var material = meta.materiality === "Material";
    var status = material || ordering.outOfSequence ? "Pending" : "Completed";
    return PAS._patchPolicy(policyId, function (p) {
      var before = { premium: p.premium, sumInsured: p.sumInsured, coverage: PAS.coverageBreakdown(p) };
      var entry = {
        date: effDate, type: "Endorsement", status: status,
        title: status === "Pending" ? "Endorsement requested — awaiting decision" : "Endorsement applied — immaterial",
        detail: meta.requestNote + (ordering.futureDated ? " Future-dated." : "") + (ordering.outOfSequence ? " OUT-OF-SEQUENCE." : ""),
        meta: Object.assign({}, meta, {
          submittedOn: todayISO(), effectiveDate: effDate,
          futureDated: ordering.futureDated, outOfSequence: ordering.outOfSequence,
          coverageBefore: before, materiality: meta.materiality || "Minor",
        }),
      };
      var updated = PAS._pushTxn(p, entry);
      if (status === "Completed") {
        var delta = Number(meta.premiumImpact) || 0;
        updated.premium = updated.premium + delta;
        /* coverageAfter belongs on the ledger row; it used to be written onto the policy itself. */
        var last = updated.history[updated.history.length - 1];
        updated.history = updated.history.slice(0, -1).concat([Object.assign({}, last, { meta: Object.assign({}, last.meta, { coverageAfter: { premium: updated.premium, sumInsured: updated.sumInsured } }) })]);
      }
      return updated;
    });
  };

  /* =============================================================================
     SECTION B — Policy record & term management
     ============================================================================= */
  /* ---------- policy_term (Veridex ERD v4.25, Module 10) ----------
     One row per term, chained by priorTermId, so a renewal adds a term instead of losing the old
     one. The live term mirrors the policy's current dates, premium and status; earlier terms are
     closed and never change again.
     Earlier terms that were never stored (seeded policies already on term 2+, or a renewal done
     through store.js's own patch path) are rebuilt from the ledger: each completed Renewal row
     carries meta.previousPremium, the premium of the term it closed. A term older than every
     renewal on file has no recorded premium, so it shows null rather than a guessed number. */
  function termIdOf(policyId, n) { return policyId + "-T" + n; }
  PAS.termIdOf = termIdOf;

  function normalizeTerms(p) {
    var current = Number(p.termNumber) || 1;
    var byNumber = {};
    (p.terms || []).forEach(function (t) { if (t && t.termNumber) byNumber[t.termNumber] = t; });
    var renewals = (p.history || []).filter(PAS.isCompletedRenewal)
      .sort(function (a, b) { return (a.seq || 0) - (b.seq || 0); });
    /* renewals[i] moved term (base + i) into term (base + i + 1). */
    var base = current - renewals.length;
    var terms = [];
    for (var k = 1; k <= current; k++) {
      var row = Object.assign({}, byNumber[k] || {});
      var live = k === current;
      var back = current - k;
      row.termNumber = k;
      row.termId = termIdOf(p.id, k);
      row.priorTermId = k > 1 ? termIdOf(p.id, k - 1) : null;
      if (live) {
        row.effectiveDate = p.effectiveDate;
        row.expirationDate = p.expirationDate;
        row.premium = p.premium;
        row.status = p.status;
      } else {
        if (!row.effectiveDate) row.effectiveDate = addYears(p.effectiveDate, -back);
        if (!row.expirationDate) row.expirationDate = addYears(row.effectiveDate, 1);
        if (row.premium === undefined) {
          var closer = renewals[k - base];
          row.premium = closer && closer.meta && typeof closer.meta.previousPremium === "number" ? closer.meta.previousPremium : null;
        }
        if (!row.status || row.status === "Active") row.status = "Renewed";
      }
      var opener = k > base ? renewals[k - base - 1] : null;
      if (!row.createdAt) row.createdAt = opener ? (opener.date || String(opener.recordedAt || "").slice(0, 10)) : row.effectiveDate;
      if (row.renewalTxnId === undefined) row.renewalTxnId = opener ? opener.id : null;
      terms.push(row);
    }
    p.terms = terms;
  }

  /* The term a date falls in. Used to place a claim's loss date on the term that was in force, the
     way the ERD ties claim.policy_snapshot_id to the policy version in force on the loss date. */
  PAS.termOnDate = function (p, iso) {
    if (!iso) return null;
    return (p.terms || []).find(function (t) {
      return t.effectiveDate && t.expirationDate && iso >= t.effectiveDate && iso < t.expirationDate;
    }) || null;
  };

  /* Ledger rows belonging to a term. Rows written since this change carry termNumber
     (policy_transaction.policy_term_id in the ERD); older rows are placed by their business date. */
  PAS.txnsInTerm = function (p, term) {
    var isLive = term.termNumber === (Number(p.termNumber) || 1);
    return (p.history || []).filter(function (h) {
      if (h.termNumber) return h.termNumber === term.termNumber;
      var d = h.date || String(h.recordedAt || "").slice(0, 10);
      /* No later term exists after the live one, so a row dated past its expiry still belongs to it. */
      return d >= term.effectiveDate && (isLive || d < term.expirationDate);
    });
  };

  /* ---------- claims (Veridex ERD v4.25, Module 11) ----------
     A claim keeps its reserve and payment history as movements (reserve_transaction and
     claim_payment in the ERD) instead of one overwritten figure. incurred, paid and reserved stay
     on the claim for every existing reader, but they are now derived from the movements:
       paid     = sum of payments
       reserved = reserve balance after the last reserve movement
       incurred = paid + reserved
     Seed claims only carry totals, so their movements are reconstructed once: an opening reserve
     for the full incurred amount on the report date, then one payment that erodes it. Those rows
     are marked seeded so nobody mistakes them for recorded history. */
  function claimIdOf(p, i) { return "CLM-" + String(p.id).replace(/^(POL|SUB)-/, "") + "-" + (i + 1); }

  function deriveClaimTotals(c) {
    var paid = 0, reserved = 0;
    (c.movements || []).forEach(function (m) {
      if (m.kind === "payment") paid += m.amount;
      if (m.kind === "reserve") reserved = m.balanceAfter;
    });
    c.paid = paid;
    c.reserved = reserved;
    c.incurred = paid + reserved;
  }

  /* The claims handler on a rebuilt movement: a named adjuster, the same one every time for the
     same claim, so the ledger always shows a person rather than a placeholder. */
  var CLAIM_HANDLERS = ["Meera Iyer", "Daniel Brooks", "Priya Nair", "Thomas Reed", "Ananya Rao"];
  function claimHandler(claimId) {
    var h = 0, s = String(claimId || "");
    for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
    return CLAIM_HANDLERS[h % CLAIM_HANDLERS.length];
  }
  PAS.claimHandler = claimHandler;

  function seedMovements(c) {
    var incurred = Number(c.incurred) || 0, paid = Number(c.paid) || 0;
    var opened = c.reportedOn;
    var paidOn = addDays(opened, 30) > todayISO() ? todayISO() : addDays(opened, 30);
    var out = [{ id: c.id + "-M1", kind: "reserve", reserveType: "indemnity", change: incurred, balanceAfter: incurred, date: opened, reason: "Opening reserve", user: claimHandler(c.id), seeded: true }];
    if (paid > 0) {
      out.push({ id: c.id + "-M2", kind: "payment", costCategory: "indemnity", amount: paid, payee: "Insured", date: paidOn, reason: "Indemnity payment", user: claimHandler(c.id), seeded: true });
      out.push({ id: c.id + "-M3", kind: "reserve", reserveType: "indemnity", change: -paid, balanceAfter: incurred - paid, date: paidOn, reason: "Reserve reduced by payment", user: claimHandler(c.id), seeded: true });
    }
    return out;
  }

  function normalizeClaims(p) {
    p.claims = (p.claims || []).map(function (c, i) {
      var claim = Object.assign({}, c);
      if (!claim.id) claim.id = claimIdOf(p, i);
      if (!claim.lossDate) claim.lossDate = claim.reportedOn;
      if (!claim.movements) claim.movements = seedMovements(claim);
      var term = PAS.termOnDate(p, claim.lossDate);
      claim.termNumber = term ? term.termNumber : null;
      deriveClaimTotals(claim);
      return claim;
    });
  }

  PAS.ensurePolicyStructure = function (p) {
    normalizeTerms(p);
    normalizeClaims(p);
    if (!p.parties) {
      p.parties = {
        namedInsured: p.holder,
        additionalInsureds: [],
        certificateHolders: [],
      };
    }
    if (!p.etag) p.etag = PAS.computeEtag(p);
    if (p.autoRenew === undefined) p.autoRenew = true;
    if (!p.relatedPolicies) p.relatedPolicies = [];
    if (!p.auditLog) p.auditLog = [];
    if (p.archived === undefined) p.archived = false;
    if (!p.packageLines) p.packageLines = p.product.indexOf("Commercial") !== -1 ? [{ line: "Property", premiumShare: 0.6 }, { line: "Liability", premiumShare: 0.4 }] : null;
    /* Every policy — not just ones created through Import quote — gets a full-detail "Policy
       document" in its Documents tab, generated (like every other field here) on read rather than
       persisted at seed time. The id is derived from the policy id, not a random uid(), so it stays
       the same across independent reads — a "View" link built from one read must still resolve on
       the next, unrelated PAS.getPolicy(id) call the linked page makes. PAS.policyDocumentPayload
       is a pure function of p's own fields, so recomputing it per read never drifts. */
    if (!(p.documents || []).some(function (d) { return d.type === "Policy Document"; })) {
      p.documents = (p.documents || []).concat([{
        id: "DOC-" + p.id + "-POLICYDOC", name: "Policy document", type: "Policy Document", version: 1,
        generatedAt: p.submittedOn || p.effectiveDate, transactionId: null,
        deliveryStatus: "Generated", deliveredAt: null,
        payload: PAS.policyDocumentPayload(p),
      }]);
    }
    return p;
  };

  PAS.policyAsOf = function (policy, asOfDate) {
    PAS.ensurePolicyStructure(policy);
    var snap = {
      id: policy.id, holder: policy.holder, status: policy.status, premium: policy.premium,
      effectiveDate: policy.effectiveDate, expirationDate: policy.expirationDate,
      termNumber: policy.termNumber, sumInsured: policy.sumInsured,
    };
    policy.history.filter(function (h) {
      return h.status === "Completed" && h.date <= asOfDate;
    }).sort(function (a, b) { return a.seq - b.seq; }).forEach(function (h) {
      if (h.type === "Issuance") snap.status = "Active";
      if (h.type === "Cancellation") { if (h.meta && h.meta.cancelType === "Modular") snap.premium -= h.meta.cancelledPremium || 0; else snap.status = "Cancelled"; }
      if (h.type === "Renewal" && h.meta && h.meta.newPremium) { snap.premium = h.meta.newPremium; snap.termNumber += 1; }
      if (h.type === "Endorsement" && h.meta && h.meta.premiumImpact) snap.premium += h.meta.premiumImpact;
      if (h.type === "Transfer" && h.meta && h.meta.newHolder) snap.holder = h.meta.newHolder;
    });
    return snap;
  };

  PAS.policyDiff = function (policy, dateA, dateB) {
    var a = PAS.policyAsOf(policy, dateA);
    var b = PAS.policyAsOf(policy, dateB);
    var changes = [];
    ["holder", "status", "premium", "termNumber"].forEach(function (k) {
      if (a[k] !== b[k]) changes.push({ field: k, before: a[k], after: b[k] });
    });
    return changes;
  };

  PAS.findDuplicatePolicies = function (holder, product) {
    return PAS.getPolicies().filter(function (p) {
      return p.holder.toLowerCase() === holder.toLowerCase() && p.product === product && p.status === "Active";
    });
  };

  PAS.addParty = function (policyId, partyType, name) {
    return PAS._patchPolicy(policyId, function (p) {
      PAS.ensurePolicyStructure(p);
      if (partyType === "additionalInsured") p.parties.additionalInsureds.push(name);
      if (partyType === "certificateHolder") p.parties.certificateHolders.push(name);
      return p;
    });
  };

  /* =============================================================================
     SECTION C — Held transaction workflow
     ============================================================================= */
  PAS.APPROVAL_LEVELS = ["Standard", "Supervisor", "Carrier"];
  PAS.SLA_HOURS = { default: 48, Material: 24, Fraud: 4, authority: 12 };

  PAS.getApprovalRequirement = function (txn) {
    if (!txn || txn.status !== "Pending") return null;
    var m = txn.meta || {};
    if (m.materiality === "Material" || txn.type === "Cancellation" && m.reason === "Fraud") return { level: "Supervisor", steps: 2, current: m.approvalStep || 0 };
    if ((m.premiumImpact || 0) > 500000 || (m.premiumDelta || 0) > 500000) return { level: "Carrier", steps: 2, current: m.approvalStep || 0 };
    return { level: "Standard", steps: 1, current: m.approvalStep || 0 };
  };

  PAS.getTxnSla = function (txn) {
    var hours = PAS.SLA_HOURS[txn.meta && txn.meta.reason] || PAS.SLA_HOURS[txn.meta && txn.meta.materiality] || PAS.SLA_HOURS.default;
    var recorded = new Date(txn.recordedAt || txn.date).getTime();
    var deadline = recorded + hours * 3600000;
    /* Demo clock — wall-clock Date.now() would mark every seeded pending txn breached years early. */
    var nowMs = new Date(PAS.todayISO() + "T12:00:00").getTime();
    var remaining = Math.round((deadline - nowMs) / 3600000);
    return { hours: hours, deadline: new Date(deadline).toISOString(), remainingHours: remaining, breached: remaining < 0 };
  };

  /* How an SLA is shown to people: in days, never raw hours. */
  function daysText(n) { return n + (n === 1 ? " day" : " days"); }
  PAS.slaLabel = function (sla) {
    var days = Math.floor(Math.abs(sla.remainingHours) / 24);
    if (sla.breached) return days ? "Overdue by " + daysText(days) : "Overdue";
    return days ? daysText(days) + " left" : "Due today";
  };
  PAS.slaTargetLabel = function (hours) {
    if (typeof hours !== "number") return hours || "—";
    return hours < 24 ? "Same day" : daysText(Math.ceil(hours / 24));
  };

  PAS.approveTxnStep = function (policyId, txnId) {
    return PAS._patchPolicy(policyId, function (p) {
      var txn = p.history.find(function (h) { return h.id === txnId; });
      var req = PAS.getApprovalRequirement(txn);
      if (!txn || !req) return p;
      var step = (txn.meta.approvalStep || 0) + 1;
      var meta = Object.assign({}, txn.meta, { approvalStep: step, approvalTrail: (txn.meta.approvalTrail || []).concat([{ by: PAS.getPasAdminIdentity(), at: new Date().toISOString(), level: req.level }]) });
      if (step < req.steps) {
        return Object.assign({}, p, { history: p.history.map(function (h) { return h.id === txnId ? Object.assign({}, h, { meta: meta, detail: h.detail + " Awaiting " + PAS.APPROVAL_LEVELS[step] + " approval." }) : h; }) });
      }
      return p;
    });
  };

  PAS.bulkApprove = function (items) {
    items.forEach(function (it) {
      var p = PAS.getPolicy(it.policyId);
      var txn = p && p.history.find(function (h) { return h.id === it.txnId; });
      if (!txn) return;
      if (txn.type === "Endorsement") PAS.decideTxn(it.policyId, it.txnId, true);
      else if (PAS.TYPE_TO_DESK[txn.type] === "advanced-desk") PAS.decideAdvancedTxn(it.policyId, it.txnId, true);
      else if (txn.type === "Cancellation") { /* needs quote — skip bulk */ }
      else if (txn.type === "Renewal") PAS.decideRenewal(it.policyId, it.txnId, true, p.premium);
      else if (txn.type === "Transfer") PAS.decideTransfer(it.policyId, it.txnId, true, txn.meta.newHolder);
    });
  };

  /* =============================================================================
     SECTION D — Issue & bind handoff
     ============================================================================= */
  /* Imports a rating-engine quote payload (the { quote, coverages, eligibility, adapter } shape
     produced upstream — see Import quote page) and mints a brand-new, immediately-Active policy
     from it. `extra` carries the fields a rating quote can't know on its own: who the insured is
     and who placed the business. The raw payload is kept in full on `quote` — it's what the
     invoice (PAS.generateInvoice) and the Cover tab's coverage breakdown read back later, so
     nothing about the original rating detail is lost on the way in. */
  PAS.importQuote = function (raw, extra) {
    extra = extra || {};
    var q = raw.quote || {};
    var qh = raw.quote_header || {};
    var id = uid("POL");
    var effectiveDate = extra.effectiveDate || qh.effective_date || todayISO();
    /* Prefer the quote's own stated expiration over a computed +1yr — quote_header carries a real
       term (term_months, validity window) when present; only fall back to the assumed annual term
       when the payload doesn't say. */
    var expirationDate = qh.expiration_date || addYears(effectiveDate, 1);
    var policy = PAS.ensurePolicyStructure({
      id: id, holder: extra.holder, product: q.lob || "Imported Quote", status: "Active",
      effectiveDate: effectiveDate, expirationDate: expirationDate,
      premium: q.finalPremium || 0, termNumber: 1,
      producer: extra.producer || "Direct", state: extra.state || q.state || "—",
      submittedOn: todayISO(), sumInsured: extra.sumInsured || "—",
      carrier: extra.carrier || PAS.CARRIERS[0], mga: extra.mga || null,
      marketType: extra.marketType || "Admitted",
      documents: [], risk: {}, claims: [],
      history: [{
        id: uid("TXN"), seq: 1, date: todayISO(), recordedAt: new Date().toISOString(),
        status: "Completed", user: PAS.getPasAdminIdentity(), type: "Issuance",
        title: "Policy created from imported rating quote",
        detail: "Imported " + (q.lob || "quote") + " quote for " + (q.state || "—") +
          (q.ratingVersion ? " (rating " + q.ratingVersion + ")" : "") + " — final premium " + money(q.finalPremium) + ".",
        meta: { source: "quote-import", ratingVersion: q.ratingVersion },
      }],
      quote: raw,
    });
    var list = PAS.getPolicies();
    list.push(policy);
    PAS._savePolicies(list);
    PAS.appendAuditLog({ action: "inbound.quoteImport", policyId: id, detail: "Policy created from imported quote JSON" });
    return policy;
  };

  /* Invoice generation reuses the same document/ledger primitives every other lifecycle action
     (schedules, COIs, DNOC notices) already goes through — PAS._docRecord + PAS._pushTxn — rather
     than inventing separate billing plumbing. The line items themselves live on policy.quote and
     are rendered by invoice.html; nothing here recomputes them. */
  /* The invoice is frozen when it is generated (invoice and invoice_line in the ERD are stored
     rows, tied to the transaction that billed them). Before this, the invoice page recomputed
     everything from the live policy on every view, so an endorsement made after the invoice was
     issued silently changed its premium and commission. doc.payload now holds what was issued;
     PAS.invoiceFor reads it. */
  PAS.generateInvoice = function (policyId) {
    return PAS._patchPolicy(policyId, function (p) {
      var count = (p.documents || []).filter(function (d) { return d.type === "Invoice"; }).length;
      var invoiceNumber = "INV-" + p.id.replace(/^POL-/, "") + "-" + (count + 1);
      var withTxn = PAS._pushTxn(p, {
        date: todayISO(), type: "Servicing", title: "Invoice generated",
        detail: invoiceNumber + " generated for " + money(p.premium) + ".",
        meta: { invoiceNumber: invoiceNumber, category: "Billing & Payments" },
      });
      var txn = withTxn.history[withTxn.history.length - 1];
      var doc = PAS._docRecord(invoiceNumber, "Invoice", count + 1, txn.id);
      doc.invoiceNumber = invoiceNumber;
      doc.termNumber = p.termNumber;
      doc.payload = PAS.invoicePayload(p, doc);
      doc.payload.frozenAt = new Date().toISOString();
      return Object.assign({}, withTxn, { documents: (p.documents || []).concat([doc]) });
    });
  };

  /* The invoice as issued. Invoices generated before freezing existed have no stored payload, so
     they fall back to a live recompute, flagged with frozenAt: null so the page can say so. */
  PAS.invoiceFor = function (policy, doc) {
    if (doc && doc.payload && doc.payload.frozenAt) return doc.payload;
    return Object.assign(PAS.invoicePayload(policy, doc), { frozenAt: null });
  };

  /* Simulated hand-off to Accounts — same convention every other "notification" in this app
     follows (PAS.recordHeldDecision's emailTo path, etc.): a real, inspectable ledger row rather
     than an actual mail transport, which nothing in this static frontend has. */
  PAS.sendInvoiceToAccounts = function (policyId, docId, emailTo) {
    var to = emailTo || "accounts@southlake.internal";
    return PAS._patchPolicy(policyId, function (p) {
      var doc = (p.documents || []).find(function (d) { return d.id === docId; });
      var withDoc = Object.assign({}, p, {
        documents: (p.documents || []).map(function (d) {
          return d.id === docId ? Object.assign({}, d, { deliveryStatus: "Delivered", deliveredAt: todayISO() }) : d;
        }),
      });
      return PAS._pushTxn(withDoc, {
        date: todayISO(), type: "Servicing", title: "Invoice sent to accounts",
        detail: (doc && doc.invoiceNumber ? doc.invoiceNumber : "Invoice") + " emailed to " + to + " via SMTP.",
        meta: { emailTo: to, category: "Billing & Payments" },
      });
    });
  };

  /* The wire shape for GET /api/v1/policies/{id}/invoices/{docId} — this is both the simulated
     API response and, verbatim, the
     file the Download button saves: the prototype mimics the Billing module receiving this exact
     JSON over the API, rather than inventing a separate export format.
     Everything below is what Accounting actually needs to process the invoice without going back
     to the policy record separately: who to pay and how much (remittance — the same broker/MGA
     commission split policy-detail's "Where the premium goes" tab computes, PAS.commissionRateOf +
     PAS.BROKER_COMMISSION_SHARE, so the two can never disagree), reconciled subtotals so the line
     items can be footed without re-deriving them by hand, and reference fields (quote number,
     rating version, underwriter of record, term number) for audit trail back to the source quote. */
  PAS.invoicePayload = function (policy, doc) {
    var q = (policy.quote && policy.quote.quote) || {};
    var iqm = (policy.quote && policy.quote.issuedQuoteMeta) || null;
    var coverages = (policy.quote && policy.quote.coverages) || [];

    var premiumBeforeFees = (q.coveragePremium || 0)
      + (q.discounts || []).reduce(function (s, d) { return s + (d.amt || 0); }, 0)
      + (q.surcharges || []).reduce(function (s, x) { return s + (x.amt || 0); }, 0);
    var totalFees = (q.fees || []).reduce(function (s, f) { return s + (f.amt || 0); }, 0);
    var totalTax = (q.tax || 0) + (q.countyTax || 0);

    var split = PAS.commissionSplit(policy, policy.premium);
    var rate = split.rate;
    var grossCommission = split.gross;
    var brokerCommission = split.broker;
    var mgaCommission = split.mga;

    return {
      invoiceNumber: doc.invoiceNumber || doc.name,
      invoiceDate: doc.generatedAt,
      /* Net 30 from invoice date — a stated convention (like the binder's +30-day expiry
         elsewhere), not read off any payload; no real payment-terms field exists anywhere in this
         data model to read instead. */
      dueDate: addDays(doc.generatedAt, 30),
      paymentTerms: "Net 30",
      currency: "USD",
      policyId: policy.id,
      quoteNumber: (iqm && iqm.quoteNumber) || null,
      ratingVersion: q.ratingVersion || null,
      termNumber: policy.termNumber,
      namedInsured: policy.holder,
      producer: policy.producer,
      underwrittenBy: PAS.underwriterOf(policy),
      carrier: policy.carrier || null,
      mga: policy.mga || null,
      state: policy.state,
      lineOfBusiness: q.lob || policy.product,
      policyTerm: { effectiveDate: policy.effectiveDate, expirationDate: policy.expirationDate },
      coverages: coverages.map(function (c) { return { name: c.name, subtotal: c.subtotal }; }),
      coveragePremium: q.coveragePremium,
      discounts: q.discounts || [],
      surcharges: q.surcharges || [],
      premiumBeforeFees: Math.round(premiumBeforeFees),
      fees: q.fees || [],
      totalFees: Math.round(totalFees),
      tax: { pct: q.taxPct, amount: q.tax },
      countyTax: q.countyName ? { name: q.countyName, rate: q.countyRate, amount: q.countyTax } : null,
      totalTax: Math.round(totalTax),
      totalPremium: q.finalPremium,
      /* Who actually gets paid, and how much — not just the gross figures above. Same computation
         policy-detail's distribution tab uses, so accounting's disbursement can never drift from
         what the app itself shows as "where the premium goes". */
      remittance: {
        commissionRate: rate,
        grossCommission: Math.round(grossCommission),
        brokerCommission: Math.round(brokerCommission),
        mgaCommission: Math.round(mgaCommission),
        carrierNet: Math.round(policy.premium - grossCommission),
      },
      deliveryStatus: doc.deliveryStatus,
      deliveredAt: doc.deliveredAt || null,
    };
  };

  /* Same Blob + object-URL + temporary <a download> pattern as registry.js's "Export CSV" button —
     the one other place in this app that saves a file to disk. */
  PAS.downloadJson = function (filename, data) {
    var blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    var a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
  };

  /* The full policy record as a customer-facing document. `coverages` reuses the same split the
     Cover tab renders from (PAS.coverageBreakdown) so the two never disagree; `coveragePremium`
     and the discount/surcharge/fee/tax lines are the raw quote figures invoice.js's line items
     are built from — kept separate because they decompose the premium two different, mutually
     exclusive ways (see the field-level comment below). Viewed on policy-document.html. */
  PAS.policyDocumentPayload = function (policy) {
    var q = (policy.quote && policy.quote.quote) || {};
    return {
      documentType: "Policy document",
      marketType: PAS.marketTypeOf(policy),
      policyId: policy.id,
      namedInsured: policy.holder,
      producer: policy.producer,
      carrier: policy.carrier,
      state: policy.state,
      product: policy.product,
      status: policy.status,
      term: { number: policy.termNumber, effectiveDate: policy.effectiveDate, expirationDate: policy.expirationDate },
      sumInsured: policy.sumInsured,
      premium: policy.premium,
      /* Informational only — how the FINAL premium splits across lines of cover. Not part of the
         additive composition below: that starts from the quote's own pre-adjustment coveragePremium
         (distinct from this split, which already nets in every discount/surcharge/fee/tax), same
         as invoice.js's line items. Mixing the two would double-count the adjustments. */
      coverages: PAS.coverageBreakdown(policy),
      coveragePremium: q.coveragePremium,
      discounts: q.discounts || [],
      surcharges: q.surcharges || [],
      fees: q.fees || [],
      tax: { pct: q.taxPct, amount: q.tax },
      ratingVersion: q.ratingVersion || null,
    };
  };

  /* Mints the paperwork a quote import produces immediately — a policy document and an invoice —
     rather than leaving the Documents tab empty until an admin generates each by hand. Both ride
     the same document/ledger primitives (_docRecord + _pushTxn) as every other lifecycle doc.
     _patchPolicy reads p through the wrapped PAS.getPolicies, which (via ensurePolicyStructure)
     has already auto-injected a placeholder "Policy document" for any policy that doesn't have a
     real one yet — filter that placeholder out before concatenating the real, freshly-dated one so
     the Documents tab doesn't end up with two. */
  PAS.generateQuoteDocuments = function (policyId) {
    PAS._patchPolicy(policyId, function (p) {
      var doc = PAS._docRecord("Policy document", "Policy Document", 1, null);
      doc.payload = PAS.policyDocumentPayload(p);
      var docs = (p.documents || []).filter(function (d) { return d.type !== "Policy Document"; }).concat([doc]);
      return PAS._pushTxn(Object.assign({}, p, { documents: docs }), {
        date: todayISO(), type: "Servicing", title: "Policy document generated",
        detail: "Policy document generated for " + p.holder + ".",
        meta: { category: "Documents" },
      });
    });
    return PAS.generateInvoice(policyId);
  };

  PAS.checkBinderExpiries = function () {
    var lapsed = [];
    PAS.getPolicies().forEach(function (p) {
      if (p.status === "Bound" && p.binder && daysBetween(todayISO(), p.binder.expiryDate) < 0) {
        PAS.raiseAdvancedTxn(p.id, "Lapse", { lapseType: "binder", requestNote: "Binder expired — automatic lapse.", initiatedBy: "System", channel: "Binder expiry job" });
        lapsed.push(p.id);
      }
    });
    return lapsed;
  };

  PAS.issueCOI = function (policyId, certificateHolder) {
    return PAS._patchPolicy(policyId, function (p) {
      PAS.ensurePolicyStructure(p);
      p.parties.certificateHolders.push(certificateHolder);
      var doc = PAS._docRecord("Certificate of insurance — " + certificateHolder, "COI", 1, null);
      doc.certificateHolder = certificateHolder;
      doc.deliveryStatus = "Generated";
      return Object.assign({}, p, { documents: (p.documents || []).concat([doc]) });
    });
  };

  /* =============================================================================
     SECTION G — Renewal administration
     ============================================================================= */
  PAS.createRenewalOffer = function (policyId, offeredPremium) {
    return PAS._patchPolicy(policyId, function (p) {
      return PAS._pushTxn(p, {
        date: todayISO(), type: "Renewal", status: "Pending",
        title: "Renewal offer issued",
        detail: "Offered premium " + money(offeredPremium || p.premium) + ". Awaiting insured acceptance.",
        meta: { phase: "offer", offeredPremium: offeredPremium || p.premium, offerDate: todayISO(), autoRenew: p.autoRenew },
      });
    });
  };

  PAS.setAutoRenew = function (policyId, flag) {
    return PAS._patchPolicy(policyId, function (p) { return Object.assign({}, p, { autoRenew: !!flag }); });
  };

  PAS.renewFromExpired = function (policyId, premium) {
    var p = PAS.getPolicy(policyId);
    if (!p || p.status !== "Expired") return null;
    return PAS._patchPolicy(policyId, function (pol) {
      return Object.assign({}, pol, {
        status: "Active", termNumber: pol.termNumber + 1,
        effectiveDate: pol.expirationDate, expirationDate: addYears(pol.expirationDate, 1), premium: premium || pol.premium,
        history: pol.history.concat([{
          id: uid("TXN"), seq: pol.history.length + 1, date: todayISO(), recordedAt: new Date().toISOString(),
          status: "Completed", user: PAS.getPasAdminIdentity(), type: "Renewal",
          title: "Expired policy renewed", detail: "Renewal from expired status (distinct from reinstatement).",
          meta: { fromExpired: true, newPremium: premium || pol.premium },
        }]),
      });
    });
  };

  /* =============================================================================
     SECTION H — Document administration
     ============================================================================= */
  PAS._docRecord = function (name, type, version, txnId) {
    return {
      id: uid("DOC"), name: name, type: type, version: version || 1,
      generatedAt: todayISO(), transactionId: txnId || null,
      deliveryStatus: "Generated", deliveredAt: null,
    };
  };

  PAS.generatePolicyDocument = function (policyId, name, type, txnId) {
    return PAS._patchPolicy(policyId, function (p) {
      var ver = ((p.documents || []).filter(function (d) { return d.name === name; }).length) + 1;
      return Object.assign({}, p, { documents: (p.documents || []).concat([PAS._docRecord(name, type, ver, txnId)]) });
    });
  };

  PAS.markDocumentDelivered = function (policyId, docId) {
    return PAS._patchPolicy(policyId, function (p) {
      return Object.assign({}, p, {
        documents: (p.documents || []).map(function (d) {
          return d.id === docId ? Object.assign({}, d, { deliveryStatus: "Delivered", deliveredAt: todayISO() }) : d;
        }),
      });
    });
  };

  PAS.reprintDocument = function (policyId, docName) {
    return PAS.generatePolicyDocument(policyId, docName, "Reprint", null);
  };

  /* =============================================================================
     SECTION I — Register & inquiry
     ============================================================================= */
  PAS.advancedSearch = function (filters) {
    filters = filters || {};
    return PAS.getPolicies().filter(function (p) {
      if (filters.status && filters.status !== "All" && p.status !== filters.status) return false;
      if (filters.product && filters.product !== "All" && p.product !== filters.product) return false;
      if (filters.state && filters.state !== "All" && p.state !== filters.state) return false;
      if (filters.archived && !p.archived) return false;
      if (filters.effectiveFrom && p.effectiveDate < filters.effectiveFrom) return false;
      if (filters.effectiveTo && p.effectiveDate > filters.effectiveTo) return false;
      if (filters.q) {
        var q = filters.q.toLowerCase();
        if (p.id.toLowerCase().indexOf(q) === -1 && p.holder.toLowerCase().indexOf(q) === -1 && (p.producer || "").toLowerCase().indexOf(q) === -1) return false;
      }
      return true;
    });
  };

  PAS.exportRegisterCsv = function (policies) {
    var rows = [["Policy ID", "Insured", "Product", "Status", "Premium", "Effective", "Expiration", "Term"]];
    policies.forEach(function (p) {
      rows.push([p.id, p.holder, p.product, p.status, p.premium, p.effectiveDate, p.expirationDate, p.termNumber]);
    });
    return rows.map(function (r) { return r.map(function (c) { return '"' + String(c).replace(/"/g, '""') + '"'; }).join(","); }).join("\n");
  };

  PAS.archivePolicy = function (policyId) {
    return PAS._patchPolicy(policyId, function (p) { return Object.assign({}, p, { archived: true }); });
  };

  /* =============================================================================
     SECTION J — Integration contracts
     ============================================================================= */
  PAS.computeEtag = function (policy) {
    var sig = policy.id + "|" + policy.status + "|" + policy.premium + "|" + policy.history.length + "|" + policy.termNumber;
    var h = 0;
    for (var i = 0; i < sig.length; i++) h = ((h << 5) - h + sig.charCodeAt(i)) | 0;
    return '"' + Math.abs(h).toString(16) + '"';
  };

  PAS.getPolicyEtag = function (policyId) {
    var p = PAS.getPolicy(policyId);
    return p ? (p.etag || PAS.computeEtag(p)) : null;
  };

  var idempotencyStore = {};
  PAS.callWithIdempotency = function (key, fn) {
    if (idempotencyStore[key]) return idempotencyStore[key];
    var result = fn();
    idempotencyStore[key] = result;
    return result;
  };

  /* =============================================================================
     SECTION K — PAS admin security & audit
     ============================================================================= */
  PAS.PAS_ADMIN_ROLES = ["Super Admin", "Admin"];
  PAS.PAS_AUTHORITY = { cancellation: 10000000, endorsement: 5000000, renewal: 20000000 };

  PAS.getPasAdminIdentity = function () {
    var role = PAS.getRole();
    return PAS.ROLES[role] ? PAS.ROLES[role].identity : "PAS Admin";
  };

  PAS.canPasAdminAct = function (action, amount) {
    if (PAS.PAS_ADMIN_ROLES.indexOf(PAS.getRole()) === -1) return { allowed: false, reason: "Role cannot perform PAS admin actions." };
    var limit = PAS.PAS_AUTHORITY[action];
    if (limit && amount > limit) return { allowed: false, reason: "Exceeds PAS admin authority limit of " + money(limit) + "." };
    return { allowed: true };
  };

  PAS.appendAuditLog = function (entry) {
    var log = PAS.getGlobalAuditLog();
    log.unshift(Object.assign({ id: uid("AUD"), at: new Date().toISOString(), user: PAS.getPasAdminIdentity(), role: PAS.getRole() }, entry));
    try { sessionStorage.setItem("pas.audit.v1", JSON.stringify(log.slice(0, 500))); } catch (e) { /* ignore */ }
  };

  PAS.getGlobalAuditLog = function () {
    try { var raw = sessionStorage.getItem("pas.audit.v1"); if (raw) return JSON.parse(raw); } catch (e) { /* ignore */ }
    return [];
  };

  PAS.checkSegregationOfDuties = function (txn) {
    if (!txn || !txn.meta) return true;
    return txn.meta.initiatedBy !== PAS.getPasAdminIdentity();
  };

  /* =============================================================================
     Internal helpers (use existing store persistence)
     ============================================================================= */
  PAS._patchPolicy = function (id, fn) {
    var list = PAS.getPolicies().map(function (p) {
      if (p.id !== id) return PAS.ensurePolicyStructure(p);
      var current = PAS.ensurePolicyStructure(Object.assign({}, p));
      var before = JSON.parse(JSON.stringify(current));
      var next = fn(current);
      if (PAS.onPolicyWrite) next = PAS.onPolicyWrite(before, next);
      next.etag = PAS.computeEtag(next);
      PAS.appendAuditLog({ action: "policy.update", policyId: id, detail: "Policy record updated", status: next.status });
      return next;
    });
    PAS._savePolicies(list);
    return list.find(function (p) { return p.id === id; });
  };

  PAS._savePolicies = function (list) {
    try { sessionStorage.setItem("pas.policies.v1", JSON.stringify(list)); } catch (e) { /* ignore */ }
  };

  PAS._pushTxn = function (p, e) {
    var entry = Object.assign({
      id: uid("TXN"), seq: p.history.length + 1, recordedAt: new Date().toISOString(),
      status: e.status || "Completed", user: PAS.getPasAdminIdentity(), termNumber: p.termNumber,
    }, e);
    return Object.assign({}, p, { history: p.history.concat([entry]) });
  };

  PAS._addPolicyToBook = function (policy) {
    var list = PAS.getPolicies();
    list.push(PAS.ensurePolicyStructure(policy));
    PAS._savePolicies(list);
  };

  /* Wrap getPolicies to ensure structure on read */
  var _origGetPolicies = PAS.getPolicies;
  PAS.getPolicies = function () {
    return _origGetPolicies().map(function (p) { return PAS.ensurePolicyStructure(p); });
  };
  var _origGetPolicy = PAS.getPolicy;
  PAS.getPolicy = function (id) {
    var p = _origGetPolicy(id);
    return p ? PAS.ensurePolicyStructure(p) : null;
  };

  /* Extend NAV */
  if (PAS.NAV) {
    /* Advanced PAS hidden from the sidebar (still reachable directly at advanced-admin.html —
       PAGE_META/PAGE_APIS below stay wired). Same hide-from-nav-but-keep-functional convention
       as servicing-desk/transfer-desk/documents/loyalty/terms in store.js's PAS.NAV. */
    // var deskGroup = PAS.NAV.find(function (g) { return g.label === "Decision desks"; });
    // if (deskGroup && !deskGroup.items.some(function (it) { return it[0] === "advanced-desk"; })) {
    //   deskGroup.items.push(["advanced-desk", "Advanced PAS", "layers", "advanced-admin.html"]);
    // }
    /* Integration section: import-quote.html. */
    if (!PAS.NAV.some(function (g) { return g.label === "Integration"; })) {
      /* Inserted before "Admin" (if present) rather than pushed to the very end, so Admin
         Configuration stays the last thing in the sidebar regardless of what else this file
         appends to PAS.NAV. */
      var integrationGroup = { label: "Integration", items: [] };
      var adminIdx = PAS.NAV.findIndex(function (g) { return g.label === "Admin"; });
      if (adminIdx === -1) PAS.NAV.push(integrationGroup);
      else PAS.NAV.splice(adminIdx, 0, integrationGroup);
    }
    var intGroup = PAS.NAV.find(function (g) { return g.label === "Integration"; });
    if (intGroup && !intGroup.items.some(function (it) { return it[0] === "import-quote"; })) {
      intGroup.items.push(["import-quote", "Import quote", "arrow-down-left", "import-quote.html"]);
    }
  }
  PAS.PAGE_META["advanced-desk"] = { nav: "advanced-desk", title: "Decision desks / Advanced PAS" };
  PAS.PAGE_META["advanced-detail"] = { nav: "advanced-desk", title: "Decision desks / Advanced PAS" };
  PAS.PAGE_META["import-quote"] = { nav: "import-quote", title: "Integration / Import quote" };
  PAS.PAGE_META["invoice"] = { nav: "registry", title: "Records / Invoice" };
  PAS.PAGE_META["policy-document"] = { nav: "registry", title: "Records / Policy document" };
  PAS.PAGE_APIS["advanced-desk"] = [["GET", "/api/v1/advanced-transactions", "Advanced PAS transaction queue"], ["POST", "/api/v1/policies/{id}/rewrites", "Rewrite policy"]];
  PAS.PAGE_APIS["import-quote"] = [["POST", "/api/v1/inbound/quote", "Imports a rating-quote payload and creates a policy from it"]];
  PAS.PAGE_APIS["invoice"] = [["POST", "/api/v1/policies/{policyId}/documents", "Renders and stores the invoice document"], ["GET", "/api/v1/policies/{policyId}/invoices/{docId}", "Returns the invoice as JSON — what the Download button saves"], ["POST", "/api/v1/policies/{policyId}/invoices/{docId}/send", "Marks the invoice delivered to Accounts"]];
  PAS.PAGE_APIS["policy-document"] = [["POST", "/api/v1/policies/{policyId}/documents", "Renders and stores the policy document"]];
  if (PAS.PAGE_APIS.detail) PAS.PAGE_APIS.detail.push(["GET", "/api/v1/policies/{policyId}/invoices/{docId}", "Downloads the invoice as JSON — the Billing module's own view of it"]);
  if (PAS.API_CATALOGUE) {
    var policiesResource = PAS.API_CATALOGUE.find(function (r) { return r.resource === "Policies"; });
    if (policiesResource) {
      policiesResource.endpoints.push(
        ["POST", "/api/v1/policies/{policyId}/invoices", "Generates an invoice from the policy's imported quote.", "Only available once a quote has been imported onto the policy (policy.quote present)."],
        ["GET", "/api/v1/policies/{policyId}/invoices/{docId}", "Returns the invoice as JSON.", "Same payload the policy detail page's Download button saves to disk — this endpoint is the Billing module's read path on the same data."],
        ["POST", "/api/v1/policies/{policyId}/invoices/{docId}/send", "Marks the invoice delivered to Accounts.", "Simulated hand-off — this prototype has no real SMTP transport."]
      );
    }
  }

  /* Renewal keeps term history. store.js's decideRenewal moves the policy onto the new term;
     re-reading through ensurePolicyStructure then closes the old term and opens the new one from
     the ledger (see normalizeTerms). The re-save persists that, so the closed term keeps its own
     dates and premium from here on. The audit argument is passed through — the earlier wrapper
     dropped it, which silently lost the reviewer's comment on every renewal. */
  var _decideRenewal = PAS.decideRenewal;
  PAS.decideRenewal = function (id, txnId, approve, prem, audit, opts) {
    var before = PAS.getPolicy(id);
    var result = _decideRenewal(id, txnId, approve, prem, audit, opts);
    if (approve && before) {
      PAS._patchPolicy(id, function (p) {
        var terms = (p.terms || []).map(function (t) {
          if (t.termNumber !== before.termNumber) return t;
          return Object.assign({}, t, {
            effectiveDate: before.effectiveDate, expirationDate: before.expirationDate,
            premium: before.premium, status: "Renewed", closedAt: todayISO(),
          });
        });
        return Object.assign({}, p, { terms: terms });
      });
    }
    return result;
  };

  /* ---------- claim reserve and payment movements ----------
     Each write adds a movement; nothing edits an earlier one. Claims are their own module in the
     ERD, so these do not add PAS ledger rows — they go to the admin audit log instead. */
  function patchClaim(policyId, claimId, action, fn) {
    var err = null;
    var updated = PAS._patchPolicy(policyId, function (p) {
      var claims = (p.claims || []).map(function (c) {
        if (c.id !== claimId) return c;
        var res = fn(Object.assign({}, c, { movements: (c.movements || []).slice() }));
        if (typeof res === "string") { err = res; return c; }
        deriveClaimTotals(res);
        return res;
      });
      return Object.assign({}, p, { claims: claims });
    });
    if (err) return { ok: false, error: err };
    PAS.appendAuditLog({ action: action, policyId: policyId, detail: claimId });
    return { ok: true, policy: updated };
  }

  function nextMovementId(c) { return c.id + "-M" + ((c.movements || []).length + 1); }
  function lastBalance(c) {
    var bal = 0;
    (c.movements || []).forEach(function (m) { if (m.kind === "reserve") bal = m.balanceAfter; });
    return bal;
  }

  PAS.setClaimReserve = function (policyId, claimId, newBalance, reason) {
    var amount = Number(newBalance);
    return patchClaim(policyId, claimId, "claim.reserve", function (c) {
      if (c.status !== "Open") return "Only an open claim's reserve can change.";
      if (!(amount >= 0)) return "Enter a reserve of zero or more.";
      if (!String(reason || "").trim()) return "Give a reason for the reserve change.";
      var change = amount - lastBalance(c);
      if (change === 0) return "That is already the reserve.";
      c.movements.push({ id: nextMovementId(c), kind: "reserve", reserveType: "indemnity", change: change, balanceAfter: amount, date: todayISO(), reason: String(reason).trim(), user: PAS.actorName() });
      return c;
    });
  };

  PAS.recordClaimPayment = function (policyId, claimId, amount, payee, reason) {
    var amt = Number(amount);
    return patchClaim(policyId, claimId, "claim.payment", function (c) {
      if (c.status !== "Open") return "Payments can only be made on an open claim.";
      if (!(amt > 0)) return "Enter a payment amount above zero.";
      var bal = lastBalance(c);
      if (amt > bal) return "Payment is more than the reserve of " + money(bal) + ". Raise the reserve first.";
      if (!String(reason || "").trim()) return "Give a reason for the payment.";
      var who = PAS.actorName();
      c.movements.push({ id: nextMovementId(c), kind: "payment", costCategory: "indemnity", amount: amt, payee: String(payee || "Insured").trim() || "Insured", date: todayISO(), reason: String(reason).trim(), user: who });
      c.movements.push({ id: nextMovementId(c), kind: "reserve", reserveType: "indemnity", change: -amt, balanceAfter: bal - amt, date: todayISO(), reason: "Reserve reduced by payment", user: who });
      return c;
    });
  };

  PAS.closeClaim = function (policyId, claimId, reason) {
    return patchClaim(policyId, claimId, "claim.close", function (c) {
      if (c.status !== "Open") return "This claim is already closed.";
      if (!String(reason || "").trim()) return "Give a reason for closing the claim.";
      var bal = lastBalance(c);
      if (bal !== 0) {
        c.movements.push({ id: nextMovementId(c), kind: "reserve", reserveType: "indemnity", change: -bal, balanceAfter: 0, date: todayISO(), reason: "Reserve released on closing: " + String(reason).trim(), user: PAS.actorName() });
      }
      c.status = "Closed";
      c.closedOn = todayISO();
      return c;
    });
  };


  /* =============================================================================
     SECTION — Billing plans, payments, follow-up mail and tasks
     The Billing module owns real payments; the prototype derives a plan and a schedule from each
     policy so the team can see, month by month, what was due and what has come in, and chase the
     rest. Recorded payments, sent follow-ups and tasks are kept for the demo session.
     ============================================================================= */
  var PAYMENTS_KEY = "pas.payments.v1", FOLLOWUPS_KEY = "pas.followups.v1", TASKS_KEY = "pas.tasks.v1";
  function readStore(key, fallback) {
    var raw;
    try { raw = sessionStorage.getItem(key); } catch (e) { raw = null; }
    if (raw) { try { var v = JSON.parse(raw); if (v && typeof v === "object") return v; } catch (e) { /* fall through */ } }
    return fallback;
  }
  function writeStore(key, value) {
    try { sessionStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* storage unavailable */ }
  }
  function hashText(s) {
    var h = 0; s = String(s || "");
    for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
    return h;
  }
  function addMonthsISO(iso, n) {
    var d = new Date(iso + "T00:00:00Z");
    var day = d.getUTCDate();
    d.setUTCDate(1);
    d.setUTCMonth(d.getUTCMonth() + n);
    var last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
    d.setUTCDate(Math.min(day, last));
    return d.toISOString().slice(0, 10);
  }
  PAS.addMonths = addMonthsISO;

  /* ---- billing plan: full payment, or EMI (equal monthly instalments) ---- */
  PAS.BILLING_PLANS = {
    full: { label: "Full payment", instalments: 1 },
    emi6: { label: "EMI, 6 months", instalments: 6 },
    emi12: { label: "EMI, 12 months", instalments: 12 },
  };
  PAS.billingPlanOf = function (p) {
    if (!p || ["Referred", "Declined"].indexOf(p.status) !== -1 || !(p.premium > 0) || !p.effectiveDate) return null;
    var key = PAS.BILLING_PLANS[p.billingPlan] ? p.billingPlan : (function () { var n = hashText(p.id) % 10; return n < 4 ? "full" : n < 8 ? "emi12" : "emi6"; })();
    var spec = PAS.BILLING_PLANS[key];
    return { key: key, label: spec.label, instalments: spec.instalments, isEmi: key !== "full", premium: p.premium };
  };
  /* The date billing stopped: the day a cancellation took effect, or the end of the term. */
  function billingEndOf(p) {
    if (p.status === "Cancelled") {
      var cx = (p.history || []).filter(function (h) { return h.type === "Cancellation" && h.status === "Completed"; }).pop();
      if (cx && cx.date) return cx.date;
    }
    return p.expirationDate || null;
  }
  function cancelledForNonPayment(p) {
    return p.status === "Cancelled" && (p.history || []).some(function (h) { return h.type === "Cancellation" && h.status === "Completed" && h.meta && h.meta.reason === "Non-Payment"; });
  }
  function paymentKey(policyId, no) { return policyId + "#" + no; }
  PAS.getPaymentRecords = function () { return readStore(PAYMENTS_KEY, {}); };

  /* One row per instalment: due date, amount, and whether it has been paid. An instalment before
     today is paid unless the policy shows trouble collecting it; a later one is simply not due yet. */
  PAS.paymentSchedule = function (p) {
    var plan = PAS.billingPlanOf(p);
    if (!plan) return [];
    var n = plan.instalments, total = Math.round(p.premium * 100), base = Math.floor(total / n), rest = total - base * n;
    var today = todayISO(), saved = PAS.getPaymentRecords(), endsOn = billingEndOf(p), nonPay = cancelledForNonPayment(p);
    var rows = [];
    for (var i = 0; i < n; i++) {
      var due = i === 0 ? p.effectiveDate : addMonthsISO(p.effectiveDate, i);
      if (i > 0 && endsOn && due > endsOn) break;
      var amount = (base + (i === n - 1 ? rest : 0)) / 100;
      var key = paymentKey(p.id, i + 1), rec = saved[key], paidOn = null;
      /* A bound policy is not billed past its first payment until it is issued. Its first payment is
         in already when something else is what holds it: a failed issue, an open condition, an expired
         binder or a premium over the automatic limit; otherwise it is the payment it is waiting for. */
      var boundLater = p.status === "Bound" && i > 0;
      if (rec) paidOn = rec.paidOn;
      else if (p.status === "Bound") {
        var held = p.issueFailure || PAS.issueBlockers(p).length > 0 || PAS.requiresManualIssue(p);
        if (i === 0 && held && hashText(key) % 100 < 70) paidOn = addDays(p.binder && p.binder.boundOn ? p.binder.boundOn : due, 1) > today ? today : addDays(p.binder && p.binder.boundOn ? p.binder.boundOn : due, 1);
      } else if (due <= today) {
        var unpaidTail = nonPay && endsOn && due >= addDays(endsOn, -45);
        var roll = hashText(key) % 100;
        if (!unpaidTail && roll >= 10) paidOn = addDays(due, roll % 5) > today ? today : addDays(due, roll % 5);
      }
      var paid = !!paidOn;
      var daysLate = !paid && !boundLater && due < today ? daysBetween(due, today) : 0;
      rows.push({
        key: key, policyId: p.id, no: i + 1, of: n, due: due, amount: amount, paid: paid, paidOn: paidOn,
        method: rec ? rec.method : null, reference: rec ? rec.reference : null, recorded: !!rec,
        state: paid ? "Paid" : daysLate > 0 ? "Overdue" : "Upcoming", daysLate: daysLate, plan: plan.label, planKey: plan.key,
      });
    }
    return rows;
  };
  /* A bound policy issues only after its first payment: this says whether that payment is in. */
  PAS.issuePaymentPaid = function (p) {
    var first = PAS.paymentSchedule(p)[0];
    return !first || first.paid;
  };
  /* Where a policy stands on payment, for the register: paid up, not paid, or overdue. */
  PAS.paymentStatusOf = function (p) {
    var plan = PAS.billingPlanOf(p);
    if (!plan) return { key: "none", label: "No billing yet", paid: 0, total: 0, outstanding: 0 };
    var rows = PAS.paymentSchedule(p);
    var paid = rows.filter(function (r) { return r.paid; }).length;
    var overdue = rows.filter(function (r) { return r.state === "Overdue"; });
    var awaitingFirst = p.status === "Bound" && rows.length && !rows[0].paid;
    var key = overdue.length ? "overdue" : awaitingFirst ? "unpaid" : "paid";
    var outstanding = rows.filter(function (r) { return !r.paid && (r.due <= todayISO() || (p.status === "Bound" && r.no === 1)); }).reduce(function (t, r) { return t + r.amount; }, 0);
    return { key: key, label: key === "paid" ? "Paid" : key === "overdue" ? "Overdue" : "Not paid", paid: paid, total: rows.length, outstanding: outstanding, plan: plan };
  };
  /* Every instalment across a list of policies, with the policy it belongs to. */
  PAS.paymentRows = function (policies) {
    var out = [];
    (policies || []).forEach(function (p) {
      PAS.paymentSchedule(p).forEach(function (r) { r.p = p; out.push(r); });
    });
    return out;
  };
  /* A bound policy that is held for another reason shows its first payment as already in. Before one
     of those reasons is cleared, make that payment a real record, so clearing it does not make the
     payment look unpaid again. */
  PAS.pinFirstPayment = function (policyId) {
    var p = PAS.getPolicy(policyId);
    if (!p || p.status !== "Bound") return;
    var row = PAS.paymentSchedule(p)[0];
    if (!row || !row.paid) return;
    var all = PAS.getPaymentRecords();
    if (all[row.key]) return;
    all[row.key] = { paidOn: row.paidOn, method: "Bank transfer", reference: "On file", recordedBy: "System", recordedAt: new Date().toISOString() };
    writeStore(PAYMENTS_KEY, all);
  };
  PAS.recordPayment = function (policyId, no, data) {
    var p = PAS.getPolicy(policyId);
    if (!p) return { ok: false, error: "Policy not found." };
    var row = PAS.paymentSchedule(p).filter(function (r) { return r.no === Number(no); })[0];
    if (!row) return { ok: false, error: "That instalment is not on this policy's schedule." };
    if (row.paid) return { ok: false, error: "This instalment is already paid." };
    var paidOn = (data && data.paidOn) || todayISO();
    if (paidOn > todayISO()) return { ok: false, error: "The payment date cannot be in the future." };
    var all = PAS.getPaymentRecords();
    all[row.key] = { paidOn: paidOn, method: (data && data.method) || "Bank transfer", reference: (data && String(data.reference || "").trim()) || null, recordedBy: PAS.getActingIdentity ? PAS.getActingIdentity() : "" };
    writeStore(PAYMENTS_KEY, all);
    if (PAS.api && PAS.api.notify) PAS.api.notify({ kind: "event", tone: "green", title: "Payment received", detail: policyId + ", " + (row.of > 1 ? "instalment " + row.no + " of " + row.of : "full premium") + ", " + money(row.amount) });
    /* Payment is what a bound policy was waiting for: issue it now if the system may, or say who has to. */
    var outcome = null;
    if (p.status === "Bound" && row.no === 1 && PAS.tryAutoIssue) {
      outcome = PAS.tryAutoIssue(policyId);
      if (PAS.api && PAS.api.notify) {
        if (outcome.issued) PAS.api.notify({ kind: "event", tone: "green", title: "Policy issued automatically", detail: policyId + " was issued as soon as the payment came in." });
        else PAS.api.notify({ kind: "event", tone: "amber", title: "Payment received, a person must issue", detail: policyId + ": " + outcome.reasons.join(" ") });
      }
      if (!outcome.issued) PAS.addTask({ title: "Check and issue " + policyId, type: "reminder", due: todayISO(), priority: "High", policyId: policyId, source: "payment", notes: outcome.reasons.join(" ") });
    }
    return { ok: true, issued: !!(outcome && outcome.issued), reasons: outcome ? outcome.reasons : [] };
  };

  /* ---- people and mail ---- */
  function slugOf(name) { return String(name || "contact").toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "contact"; }
  PAS.emailOf = function (name) { return slugOf(name) + "@example.com"; };
  /* Who to write to about a policy: the broker, or the MGA when it was written direct. */
  PAS.mailRecipientOf = function (p) {
    var name = p.producer && p.producer !== "Direct" ? p.producer : (p.mga || p.holder);
    return { name: name, email: PAS.emailOf(name), role: p.producer && p.producer !== "Direct" ? "Broker" : (p.mga ? "MGA" : "Insured") };
  };
  function longDate(iso) { return iso ? PAS.fmtDate(iso) : "—"; }
  /* One mail layout for every follow-up: a short lead for the kind of message, then the same policy
     summary and sign-off, so a payment chase, a condition check and a decision update read alike. */
  PAS.mailTemplate = function (kind, p, ctx) {
    ctx = ctx || {};
    var to = PAS.mailRecipientOf(p), me = PAS.getActingIdentity ? PAS.getActingIdentity() : "PAS team";
    var subject, lead = [], facts = [["Policy", p.id], ["Insured", p.holder], ["Product", p.product]];
    if (kind === "payment" && ctx.instalment) {
      var r = ctx.instalment;
      subject = "Payment follow-up: " + p.id + (r.of > 1 ? ", instalment " + r.no + " of " + r.of : ", premium") + " due " + longDate(r.due);
      if (p.status === "Bound") {
        lead.push("This policy is bound but we cannot issue it until the " + (r.of > 1 ? "first instalment" : "premium") + " below is received.");
        lead.push("Please tell us when it will be paid, or how you would like us to proceed.");
      } else {
        lead.push("We have not yet received the " + (r.of > 1 ? "instalment" : "premium") + " below" + (r.daysLate ? ", now " + r.daysLate + " day" + (r.daysLate === 1 ? "" : "s") + " past its due date." : "."));
        lead.push("Please confirm when it was paid, or let us know when we can expect it.");
      }
      facts.push(["Billing plan", r.plan], ["Amount", money(r.amount)], ["Due", longDate(r.due)]);
      if (p.status === "Bound" && p.binder) facts.push(["Binder expires", longDate(p.binder.expiryDate)]);
    } else if (kind === "condition" && ctx.condition) {
      var c = ctx.condition;
      subject = "Quick check: condition on " + p.id + ", due " + longDate(c.dueDate || c.due_date);
      lead.push("One condition on this policy is still open. Could you confirm where it stands and send any supporting documents?");
      facts.push(["Condition", c.conditionText || c.condition_text], ["Due", longDate(c.dueDate || c.due_date)], ["If not met", PAS.displayValue ? PAS.displayValue(c.consequence) : c.consequence]);
    } else if (kind === "decision" && ctx.entry) {
      var e = ctx.entry;
      subject = "Decision update: " + (e.action || "Update") + " on " + p.id;
      lead.push("A decision was recorded on this policy. The details are below for your records.");
      facts.push(["Decision", e.action || "—"], ["Recorded by", e.user || "—"], ["Date", e.at ? longDate(String(e.at).slice(0, 10)) : "—"], ["Comment", e.comment || "—"]);
    } else {
      subject = "Policy " + p.id;
      lead.push("Following up on the policy below.");
    }
    var body = "Dear " + to.name + ",\n\n" + lead.join("\n") + "\n\n" +
      facts.map(function (f) { return f[0] + ": " + f[1]; }).join("\n") + "\n\nKind regards,\n" + me + "\nVikram & Sons";
    return { to: to.email, toName: to.name, toRole: to.role, subject: subject, body: body };
  };
  PAS.getFollowUps = function () { return readStore(FOLLOWUPS_KEY, []); };
  PAS.logFollowUp = function (data) {
    var list = PAS.getFollowUps();
    var item = { id: uid("FU"), policyId: data.policyId, kind: data.kind, ref: data.ref || null, to: data.to, subject: data.subject, sentOn: todayISO(), by: PAS.getActingIdentity ? PAS.getActingIdentity() : "" };
    list.unshift(item);
    writeStore(FOLLOWUPS_KEY, list.slice(0, 300));
    if (PAS.api && PAS.api.notify) PAS.api.notify({ kind: "event", tone: "blue", title: "Follow-up logged", detail: data.subject });
    return item;
  };
  PAS.lastFollowUp = function (policyId, kind, ref) {
    return PAS.getFollowUps().filter(function (f) { return f.policyId === policyId && f.kind === kind && (ref == null || f.ref === ref); })[0] || null;
  };

  /* ---- tasks: my reminders, and work given to other people ---- */
  PAS.TASK_PRIORITIES = ["High", "Normal", "Low"];
  function seedTasks() {
    var me = PAS.getActingIdentity ? PAS.getActingIdentity() : "Vikram", t = todayISO();
    return [
      { id: "TSK-SEED1", title: "Review policies with unpaid instalments", type: "reminder", assignee: me, createdBy: me, due: addDays(t, 1), priority: "High", status: "open", policyId: null, source: "manual", notes: "Open Payments and filter by Not paid.", createdOn: addDays(t, -2), doneOn: null },
      { id: "TSK-SEED2", title: "Chase outstanding policy conditions with brokers", type: "assigned", assignee: "R. Alvarez", createdBy: me, due: addDays(t, 3), priority: "Normal", status: "open", policyId: null, source: "manual", notes: "", createdOn: addDays(t, -1), doneOn: null },
    ];
  }
  PAS.getTasks = function () { return readStore(TASKS_KEY, null) || seedTasks(); };
  function saveTasks(list) { writeStore(TASKS_KEY, list); }
  PAS.TASK_ASSIGNEES = function () {
    var names = [];
    Object.keys(PAS.ROLES || {}).forEach(function (k) { var id = PAS.ROLES[k].identity; if (id && names.indexOf(id) === -1) names.push(id); });
    (PAS.getUsers ? PAS.getUsers() : []).forEach(function (u) { if (u.name && names.indexOf(u.name) === -1) names.push(u.name); });
    return names;
  };
  PAS.addTask = function (data) {
    var title = String((data && data.title) || "").trim();
    if (!title) return { ok: false, error: "Give the task a title." };
    var me = PAS.getActingIdentity ? PAS.getActingIdentity() : "";
    var type = data.type === "assigned" ? "assigned" : "reminder";
    var assignee = type === "reminder" ? me : String(data.assignee || "").trim();
    if (type === "assigned" && !assignee) return { ok: false, error: "Choose who the task is for." };
    if (!data.due) return { ok: false, error: "Choose a due date." };
    var task = {
      id: uid("TSK"), title: title, type: type, assignee: assignee, createdBy: me, due: data.due,
      priority: PAS.TASK_PRIORITIES.indexOf(data.priority) !== -1 ? data.priority : "Normal", status: "open",
      policyId: data.policyId || null, source: data.source || "manual", notes: String(data.notes || "").trim(), createdOn: todayISO(), doneOn: null,
    };
    var list = PAS.getTasks();
    list.unshift(task);
    saveTasks(list);
    return { ok: true, task: task };
  };
  PAS.setTaskStatus = function (id, status) {
    var list = PAS.getTasks(), t = list.filter(function (x) { return x.id === id; })[0];
    if (!t) return { ok: false, error: "Task not found." };
    t.status = status === "done" ? "done" : "open";
    t.doneOn = t.status === "done" ? todayISO() : null;
    saveTasks(list);
    return { ok: true };
  };
  PAS.deleteTask = function (id) {
    saveTasks(PAS.getTasks().filter(function (x) { return x.id !== id; }));
    return { ok: true };
  };

  /* ---- priority of a pending approval: suggested from its SLA, unless a person has set one ---- */
  var APPROVAL_PRIORITY_KEY = "pas.approvalPriority.v1";
  function approvalKey(t) { return t.p.id + "#" + t.h.id; }
  PAS.suggestedApprovalPriority = function (t) {
    var sla = PAS.getTxnSla(t.h);
    if (sla.breached || sla.remainingHours <= 24) return "High";
    return sla.remainingHours <= 72 ? "Normal" : "Low";
  };
  PAS.approvalPriorityOf = function (t) {
    var set = readStore(APPROVAL_PRIORITY_KEY, {})[approvalKey(t)];
    var manual = PAS.TASK_PRIORITIES.indexOf(set) !== -1;
    return { value: manual ? set : PAS.suggestedApprovalPriority(t), manual: manual };
  };
  /* Any value that is not a priority clears the choice, so the item follows its SLA again. */
  PAS.setApprovalPriority = function (t, value) {
    var all = readStore(APPROVAL_PRIORITY_KEY, {});
    if (PAS.TASK_PRIORITIES.indexOf(value) !== -1) all[approvalKey(t)] = value;
    else delete all[approvalKey(t)];
    writeStore(APPROVAL_PRIORITY_KEY, all);
  };

  PAS.checkBinderExpiries();
})(window);
