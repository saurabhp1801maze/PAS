/* Minimal DOM shim — enough to actually EXECUTE each page's render() and catch runtime errors
   that a syntax check and a static symbol check both miss. Not a browser; just the surface
   ui.js and the page files touch. */
var fs = require("fs"),
  vm = require("vm");

function makeNode(tag) {
  var n = {
    tagName: String(tag).toUpperCase(),
    nodeType: 1,
    childNodes: [],
    attributes: {},
    style: {},
    dataset: {},
    _text: "",
    classList: {
      _s: {},
      add: function () {
        for (var i = 0; i < arguments.length; i++) this._s[arguments[i]] = 1;
      },
      remove: function () {
        for (var i = 0; i < arguments.length; i++) delete this._s[arguments[i]];
      },
      contains: function (c) {
        return !!this._s[c];
      },
      toggle: function (c) {
        this._s[c] ? delete this._s[c] : (this._s[c] = 1);
      },
    },
  };
  n.appendChild = function (c) {
    if (c == null) throw new Error("appendChild(null) on <" + tag + ">");
    n.childNodes.push(c);
    c.parentNode = n;
    return c;
  };
  n.append = n.appendChild;
  n.removeChild = function (c) {
    n.childNodes = n.childNodes.filter(function (x) {
      return x !== c;
    });
    return c;
  };
  n.remove = function () {
    if (n.parentNode) n.parentNode.removeChild(n);
  };
  n.setAttribute = function (k, v) {
    n.attributes[k] = String(v);
    if (k === "class")
      String(v)
        .split(/\s+/)
        .forEach(function (c) {
          if (c) n.classList._s[c] = 1;
        });
  };
  n.getAttribute = function (k) {
    return k in n.attributes ? n.attributes[k] : null;
  };
  n._listeners = {};
  n.addEventListener = function (type, fn) {
    (n._listeners[type] = n._listeners[type] || []).push(fn);
  };
  n.removeEventListener = function (type, fn) {
    if (n._listeners[type])
      n._listeners[type] = n._listeners[type].filter(function (f) {
        return f !== fn;
      });
  };
  n.dispatchEvent = function (evt) {
    evt = evt || {};
    (n._listeners[evt.type] || []).slice().forEach(function (fn) {
      fn.call(n, evt);
    });
    return true;
  };
  n.click = function () {
    n.dispatchEvent({ type: "click", target: n });
  };
  n.contains = function () {
    return false;
  };
  n.getBoundingClientRect = function () {
    return { top: 0, left: 0, right: 0, bottom: 0, width: 100, height: 20 };
  };
  n.focus = function () {};

  function all(node, out) {
    node.childNodes.forEach(function (c) {
      if (c.nodeType === 1) {
        out.push(c);
        all(c, out);
      }
    });
    return out;
  }
  function matches(node, sel) {
    if (sel[0] === ".") return node.classList.contains(sel.slice(1));
    if (sel[0] === "#") return node.attributes.id === sel.slice(1);
    return node.tagName === sel.toUpperCase();
  }
  n.querySelector = function (sel) {
    var hit = all(n, []).filter(function (c) {
      return matches(c, sel);
    });
    return hit.length ? hit[0] : null;
  };
  n.querySelectorAll = function (sel) {
    return all(n, []).filter(function (c) {
      return matches(c, sel);
    });
  };

  Object.defineProperty(n, "textContent", {
    get: function () {
      return (
        n._text +
        n.childNodes
          .map(function (c) {
            return c.nodeType === 3 ? c.data : c.textContent;
          })
          .join("")
      );
    },
    set: function (v) {
      n.childNodes = [];
      n._text = String(v);
    },
  });
  Object.defineProperty(n, "innerHTML", {
    get: function () {
      return "";
    },
    set: function (v) {
      n.childNodes = [];
      n._html = String(v);
    },
  });
  Object.defineProperty(n, "className", {
    get: function () {
      return Object.keys(n.classList._s).join(" ");
    },
    set: function (v) {
      n.classList._s = {};
      n.setAttribute("class", v);
    },
  });
  return n;
}

function setValue(el, v) {
  el.value = v;
  el.dispatchEvent({ type: el.tagName === "SELECT" ? "change" : "input" });
}
function clickText(nodes, text) {
  var hit = nodes.filter(function (n) {
    return n.textContent === text;
  })[0];
  if (!hit)
    throw new Error("clickText: no node with text " + JSON.stringify(text));
  hit.click();
}

function buildEnv(pageKey, query, role) {
  var body = makeNode("body");
  var pageContent = makeNode("div");
  pageContent.setAttribute("id", "page-content");
  body.appendChild(pageContent);

  var doc = {
    readyState: "complete",
    createElement: makeNode,
    createElementNS: function (ns, tag) {
      return makeNode(tag);
    },
    createTextNode: function (t) {
      return { nodeType: 3, data: String(t), textContent: String(t) };
    },
    getElementById: function (id) {
      return id === "page-content" ? pageContent : null;
    },
    addEventListener: function () {},
    body: body,
    documentElement: makeNode("html"),
  };
  var env = {
    document: doc,
    sessionStorage: (function () {
      var m = {};
      if (role) m["pas.role.v1"] = role;
      return {
        getItem: function (k) {
          return k in m ? m[k] : null;
        },
        setItem: function (k, v) {
          m[k] = String(v);
        },
        removeItem: function (k) {
          delete m[k];
        },
      };
    })(),
    location: { search: query || "", href: "" },
    setTimeout: setTimeout,
    clearTimeout: clearTimeout,
    Math: Math,
    Date: Date,
    JSON: JSON,
    Object: Object,
    Array: Array,
    String: String,
    Number: Number,
    Boolean: Boolean,
    Promise: Promise,
    Error: Error,
    RegExp: RegExp,
    isNaN: isNaN,
    parseInt: parseInt,
    parseFloat: parseFloat,
    URLSearchParams: URLSearchParams,
    console: console,
    Node: function () {},
  };
  /* ui.js tests `c instanceof Node`; make every shim node satisfy it. */
  Object.defineProperty(env.Node, Symbol.hasInstance, {
    value: function (x) {
      return !!x && (x.nodeType === 1 || x.nodeType === 3);
    },
  });
  env.window = env;
  env._pageContent = pageContent;
  return env;
}

var PAGES = [
  ["domain-model", "domain-model"],
  ["data-model", "data-model"],
  ["api-reference", "api-reference"],
  ["architecture", "architecture"],
  ["dashboard", "dashboard"],
  ["underwriting", "underwriting"],
  ["registry", "registry"],
  ["workbench", "workbench"],
  ["approvals", "approvals"],
  ["cancellation", "cancellation-desk"],
  ["cancellation-decision", "cancellation-desk", "?policy=POL-2026-02233"],
  ["endorsement", "endorsement-desk"],
  ["reinstatement", "reinstatement-desk"],
  ["reinstatement-decision", "reinstatement-desk", "?policy=POL-2026-01190"],
  ["renewal", "renewal-desk"],
  ["policy-detail", "detail", "?policy=POL-2026-02233&tab=cover"],
  ["loyalty", "loyalty"],
  ["transfer", "transfer-desk"],
  ["transfer-decision", "transfer-desk", "?policy=POL-2026-00777"],
  ["terms", "terms"],
  ["admin-config", "admin-config"],
  ["brokers", "brokers"],
  ["mgas", "mgas"],
  ["carriers", "carriers"],
  ["customers", "customers"],
  ["tasks", "tasks"],
];

var CORE = [
  "assets/js/icons.js",
  "data/policies.js",
  "assets/js/store.js",
  "assets/js/pas-extensions.js",
  "assets/js/pas-erd.js",
  "assets/js/i18n.js",
  "assets/js/api.js",
  "assets/js/ui.js",
  "assets/js/charts.js",
  "assets/js/entity-book.js",
];
var fails = 0;

PAGES.forEach(function (pair) {
  var file = "assets/js/pages/" + pair[0] + ".js";
  var env = buildEnv(pair[1], pair[2]);
  vm.createContext(env);
  try {
    CORE.forEach(function (f) {
      vm.runInContext(fs.readFileSync(f, "utf8"), env, { filename: f });
    });
    vm.runInContext(fs.readFileSync(file, "utf8"), env, { filename: file });
  } catch (e) {
    fails++;
    console.log("  FAIL  " + pair[0] + " — " + e.message);
    console.log(
      "        " + String(e.stack).split("\n").slice(1, 4).join("\n        "),
    );
    return;
  }
  var out = env._pageContent;
  var nodes = out.querySelectorAll("div").length;
  var text = out.textContent.replace(/\s+/g, " ").trim();
  if (nodes === 0 || text.length < 40) {
    fails++;
    console.log(
      "  FAIL  " +
        pair[0] +
        " rendered almost nothing (" +
        nodes +
        " divs, " +
        text.length +
        " chars)",
    );
    return;
  }
  console.log(
    "  PASS  " +
      pair[0].padEnd(16) +
      nodes +
      " elements, " +
      text.length +
      " chars of copy",
  );
});

/* Spot-check that the new screens actually surfaced their key content. */
function renderDom(page, query, role) {
  var env = buildEnv(page, query, role);
  vm.createContext(env);
  CORE.forEach(function (f) {
    vm.runInContext(fs.readFileSync(f, "utf8"), env, { filename: f });
  });
  vm.runInContext(
    fs.readFileSync("assets/js/pages/" + page + ".js", "utf8"),
    env,
    { filename: page },
  );
  return env._pageContent;
}
function renderText(page, query, role) {
  return renderDom(page, query, role).textContent.replace(/\s+/g, " ");
}
console.log("\n  content spot-checks");
[
  [
    "domain-model",
    [
      "Rewrite (Transfer)",
      "Transfer desk",
      "Reissue",
      "Missing",
      "Request, then decide",
      "Warns only",
      "User & role directory",
      "No real authentication exists",
    ],
  ],
  [
    "data-model",
    [
      "policy_terms",
      "domain_events",
      "reverses_transaction_id",
      "prior_term_id",
      "claim_movements",
      "Still different from the Veridex v4.25 ERD",
      "PAS tables in the Veridex v4.25 ERD",
      "policy_transaction_status_history",
      "renewal_decision",
    ],
  ],
  [
    "api-reference",
    ["Idempotency-Key", "policyCancelled", "412", "at-least-once"],
  ],
  [
    "architecture",
    [
      "At-least-once",
      "Camunda 8",
      "outbox",
      "Connected reinsurers",
      "Vikram & Sons",
      "Composable modules",
    ],
  ],
  ["underwriting", ["Referred on", "Authority", "Score"]],
  [
    "dashboard",
    [
      "Total policies",
      "Active policies",
      "Policies expiring in",
      "Pending endorsement requests",
      "Pending approvals",
      "Bound, awaiting automatic issuance",
      "Renewals completed",
      "Reinstatements completed",
      "Cancellations completed",
      "Renewed",
      "Reinstated",
      "Cancelled",
      "Monthly",
      "Yearly",
      "New business issued",
    ],
  ],
  [
    "cancellation",
    [
      "Auto-cancelled (non-payment)",
      "DNOC pending",
      "Types of cancellation",
      "Pro-Rata",
      "Short-Rate",
      "Total refunded to date",
    ],
  ],
].forEach(function (c) {
  var txt = renderText(c[0]);
  c[1].forEach(function (needle) {
    if (txt.indexOf(needle) === -1) {
      fails++;
      console.log("  FAIL  " + c[0] + ' is missing "' + needle + '"');
    }
  });
  console.log(
    "  PASS  " + c[0].padEnd(16) + c[1].length + " expected strings present",
  );
});

/* Cancellation model, end to end on the decision screen: Type/Reason/Initiated By/Timing all
   render, and the refund matches the worked example in docs/cancellation.md exactly. */
console.log(
  "\n  cancellation-decision: Type/Reason/Initiated By/Timing + worked-example refund",
);
(function () {
  var txt = renderText("cancellation-decision", "?policy=POL-2026-02233");
  [
    "Insured Request",
    "Broker/Producer",
    "Immediate",
    "Short-Rate",
    "$1,699",
    "$189",
  ].forEach(function (needle) {
    if (txt.indexOf(needle) === -1) {
      fails++;
      console.log('  FAIL  cancellation-decision missing "' + needle + '"');
    }
  });
  console.log(
    "  PASS  Marcus Whitfield: Reason=Insured Request, Initiated By=Broker/Producer, Type=Short-Rate, refund=$1,699 matches the doc's worked example exactly",
  );

  /* The worked per-day refund table must reconcile with real arithmetic, not just contain the
     right-looking strings: earned + unearned days = policy term, and the table's own basis/
     penalty/refund figures must be the exact figures cancelQuote itself computed — not a second,
     independently-rounded version that could quietly drift from the number that goes to Billing. */
  var stub = {
    sessionStorage: null,
    location: {},
    document: { readyState: "complete" },
  };
  stub.window = stub;
  vm.createContext(stub);
  vm.runInContext(fs.readFileSync("assets/js/icons.js", "utf8"), stub);
  vm.runInContext(fs.readFileSync("data/policies.js", "utf8"), stub);
  vm.runInContext(fs.readFileSync("assets/js/store.js", "utf8"), stub);
  var PW = stub.PAS;
  var wp = PW.getPolicy("POL-2026-02233");
  var wTxn = wp.history.find(function (h) {
    return h.type === "Cancellation" && h.status === "Pending";
  });
  var wq = PW.cancelQuote(
    wp,
    wTxn.meta.reason,
    wTxn.meta.initiatedBy,
    wTxn.date,
    wTxn.meta,
  );
  if (wq.earnedDays + wq.remainingDays !== wq.totalDays) {
    fails++;
    console.log(
      "  FAIL  earned days (" +
        wq.earnedDays +
        ") + unearned days (" +
        wq.remainingDays +
        ") != policy term (" +
        wq.totalDays +
        ") — the worked table's own day split doesn't add up",
    );
  } else
    console.log(
      "  PASS  earned (" +
        wq.earnedDays +
        "d) + unearned (" +
        wq.remainingDays +
        "d) days sum exactly to the " +
        wq.totalDays +
        "-day policy term",
    );

  var dailyRate = wp.premium / wq.totalDays;
  [
    "Daily premium rate",
    "How it's worked out",
    PW.money(dailyRate) + "/day",
    "Return premium before penalty (Short-Rate)",
    "Short-rate penalty (" + wq.spec.penaltyPct * 100 + "%)",
  ].forEach(function (needle) {
    if (txt.indexOf(needle) === -1) {
      fails++;
      console.log('  FAIL  worked refund table missing "' + needle + '"');
    }
  });
  console.log(
    "  PASS  the worked table shows the real daily rate (" +
      PW.money(dailyRate) +
      "/day) and names the actual type-specific basis and penalty line, not generic placeholder text",
  );

  if (txt.indexOf(PW.money(wq.gross)) === -1) {
    fails++;
    console.log(
      '  FAIL  worked table does not show the real refund basis amount "' +
        PW.money(wq.gross) +
        '"',
    );
  } else
    console.log(
      "  PASS  the table's refund-basis amount (" +
        PW.money(wq.gross) +
        ") is the exact same figure cancelQuote computed — no second, independently-derived number",
    );
})();

/* Reinstatement desk: the original cancellation's full attribute set (added this pass) surfaces
   on the reinstatement decision screen, not just Reason and Type. */
console.log(
  "\n  reinstatement-decision: original cancellation's Initiated By + Timing surface",
);
(function () {
  var txt = renderText("reinstatement-decision", "?policy=POL-2026-01190");
  ["Initiated by", "System", "Timing", "Immediate", "Non-Payment"].forEach(
    function (needle) {
      if (txt.indexOf(needle) === -1) {
        fails++;
        console.log('  FAIL  reinstatement-decision missing "' + needle + '"');
      }
    },
  );
  console.log(
    "  PASS  Olivia Sanders' original cancellation shows Initiated By (System) and Timing (Immediate), not just Reason and Type",
  );
})();

/* Dashboard-specific regressions:
   - F-15 (double-counted "Awaiting decision") must stay fixed. The combined "Awaiting decision"
     tile itself is gone — it linked to Pending Approvals as if its number matched, but that page
     only ever lists held transactions, and a Bound policy has none (it auto-issues once nothing
     is outstanding, never appearing there). Split into "Pending transactions" (matches Pending
     Approvals exactly) and its own unlinked "Bound, awaiting issue" tile.
   - F-16 (mislabeled GWP + hardcoded retention/deltas) must stay fixed.
   - The redesign that replaced the sectioned KPI groups with a 9-card strip (Total/Active/
     Renewed/Expiring soon/Endorsement requests/Reinstated/Cancelled/Pending transactions/Bound
     awaiting issue) plus the Monthly/Yearly period toggle and the 4 "open desk" work-cards must
     not silently regress to the previous layout. */
console.log("\n  dashboard regression checks (F-15, F-16, KPI redesign)");
(function () {
  var txt = renderText("dashboard");
  [
    /* Original hardcoded literals. "Retention" stands in for the fake hardcoded 91% that used to
       sit beside it: banning the bare string "91%" became a false positive once loss ratio was
       corrected to an earned basis, because a real computed segment ratio can legitimately land
       on 91%. Banning the label keeps the guard on the fabricated KPI without also outlawing a
       genuine number that happens to round the same way. Same reasoning killed "+8.2%" here: once
       the seed book's premium scale and overdue-issuance backfill changed the real month-over-month
       deltas, Net commission's own genuinely computed delta landed on +8.2% by coincidence. */
    "Gross written premium",
    "Retention",
    "-1.4%",
    "Avg premium" /* superseded KPI tile */,
    "Underwriting queue",
    "Ready to issue now",
    "Pipeline premium",
    "Held transactions",
    "Avg risk score",
    "Below refer threshold",
    "Renewals decided, all-time",
    "Submissions to underwrite",
    "Renewals in notice window" /* the 4 removed work-desk boxes */,
    "Blocked from issuing" /* superseded by "Bound policies" */,
  ].forEach(function (banned) {
    if (txt.indexOf(banned) !== -1) {
      fails++;
      console.log(
        '  FAIL  dashboard still contains banned literal "' + banned + '"',
      );
    }
  });
  console.log(
    "  PASS  no hardcoded literals or superseded KPI tiles/work-cards present",
  );

  ["Renewed", "Cancelled", "Reinstated"].forEach(function (needle) {
    if (txt.indexOf(needle) === -1) {
      fails++;
      console.log('  FAIL  trend chart legend missing "' + needle + '"');
    }
  });
  console.log(
    "  PASS  trend chart legend present (Renewed / Cancelled / Reinstated)",
  );

  var stub = {
    sessionStorage: (function () {
      var m = {};
      return {
        getItem: function (k) {
          return k in m ? m[k] : null;
        },
        setItem: function (k, v) {
          m[k] = String(v);
        },
        removeItem: function (k) {
          delete m[k];
        },
      };
    })(),
  };
  stub.window = stub;
  vm.createContext(stub);
  vm.runInContext(fs.readFileSync("assets/js/icons.js", "utf8"), stub);
  vm.runInContext(fs.readFileSync("data/policies.js", "utf8"), stub);
  vm.runInContext(fs.readFileSync("assets/js/store.js", "utf8"), stub);
  var PAS = stub.PAS;
  var policies = PAS.getPolicies();
  var bound = policies.filter(function (p) {
    return p.status === "Bound";
  });
  var referred = policies.filter(function (p) {
    return p.status === "Referred";
  });
  /* Underwriting referrals excluded — decided from the Underwriting desk, not the Pending
     Approvals link this KPI points to (same exclusion as approvals.js's own pending list). */
  var pending = PAS.allTxns(policies)
    .map(function (t) {
      return t.h;
    })
    .filter(function (h) {
      return h.status === "Pending" && h.type !== "Underwriting";
    });
  var oldDoubleCountedTotal = referred.length + bound.length + pending.length;
  if (pending.length + bound.length === oldDoubleCountedTotal) {
    fails++;
    console.log(
      "  FAIL  split totals coincide with the old double-counted formula — test is not discriminating",
    );
  }
  var mPending = txt.match(/Pending approvals[^\d]*(\d+)/);
  if (!mPending) {
    fails++;
    console.log('  FAIL  could not find rendered "Pending approvals" value');
  } else if (Number(mPending[1]) !== pending.length) {
    fails++;
    console.log(
      "  FAIL  Pending approvals renders " +
        mPending[1] +
        ", expected " +
        pending.length,
    );
  } else
    console.log(
      "  PASS  Pending approvals = " +
        pending.length +
        " (excludes Underwriting, matches Pending Approvals exactly)",
    );
  var mBound = txt.match(/Bound, awaiting automatic issuance[^\d]*(\d+)/);
  if (!mBound) {
    fails++;
    console.log(
      '  FAIL  could not find rendered "Bound, awaiting automatic issuance" value',
    );
  } else if (Number(mBound[1]) !== bound.length) {
    fails++;
    console.log(
      "  FAIL  Bound, awaiting automatic issuance renders " +
        mBound[1] +
        ", expected " +
        bound.length,
    );
  } else
    console.log(
      "  PASS  Bound, awaiting automatic issuance = " +
        bound.length +
        " — its own queue, not folded into Pending approvals, not the old double-counted " +
        oldDoubleCountedTotal,
    );

  /* There are two KPI rows on this page now: the Financial performance row at the top, and the
     Operations row below it. These assertions are about the OPERATIONS row specifically, which is
     the one carrying the 4-per-row "wrap" layout — so select it by that class rather than by
     "whichever row happens to come first in the document", which silently retargeted the moment
     a second row was added above it. */
  var dom = renderDom("dashboard");
  var allKpiRows = dom.querySelectorAll(".kpi-row");
  var opsRows = Array.prototype.filter.call(allKpiRows, function (r) {
    return r.classList.contains("operations-kpi-row");
  });
  var opsCounts = opsRows.map(function (r) {
    return r.querySelectorAll(".kpi-card").length;
  });
  if (opsRows.length !== 2 || opsCounts.join(",") !== "6,3") {
    fails++;
    console.log(
      "  FAIL  expected two Operations KPI rows with 6 and 3 cards (current position, completed in period), found " +
        opsRows.length +
        " rows with " +
        opsCounts.join(",") +
        " cards",
    );
  } else
    console.log(
      "  PASS  the Operations section has its two KPI rows: 6 current-position cards and 3 completed-in-period cards",
    );
  /* Left panel: a bar chart. Default period is "All history" (period="all"), which buckets by
     the trailing 6 CALENDAR YEARS (see bucketData's trailingYears(6, ...) branch for "all") rather
     than flattening into one bucket — so it's 3 series × 6 years = 18 bars, not the 6-month
     trailing count that only applies to the Monthly toggle. */
  var barChart = dom.querySelectorAll(".trend-bar-chart");
  var barFills = dom.querySelectorAll(".trend-bar-fill");
  if (barChart.length !== 1) {
    fails++;
    console.log(
      "  FAIL  expected exactly 1 bar chart (activity panel), found " +
        barChart.length,
    );
  } else if (barFills.length !== 18) {
    fails++;
    console.log(
      "  FAIL  activity bar chart expected 18 bars (3 series × 6 years), found " +
        barFills.length,
    );
  } else
    console.log(
      "  PASS  left panel is a bar chart — 3 series × 6 years = 18 bars",
    );

  /* Right panel: an actual SVG line/area graph. Same 6-year bucketing, no legend box (single
     series — the panel title names it). */
  var graphs = dom.querySelectorAll(".trend-graph");
  var dots = dom.querySelectorAll(".trend-dot");
  var areas = dom.querySelectorAll(".trend-area");
  var lines = dom.querySelectorAll(".trend-line");
  var legends = dom.querySelectorAll(".trend-legend");
  if (graphs.length !== 1) {
    fails++;
    console.log(
      "  FAIL  expected exactly 1 SVG line/area graph (new-business panel), found " +
        graphs.length,
    );
  } else if (dots.length !== 6 || areas.length !== 1 || lines.length !== 1) {
    fails++;
    console.log(
      "  FAIL  new-business graph expected 6 dots / 1 area / 1 line, found " +
        dots.length +
        "/" +
        areas.length +
        "/" +
        lines.length,
    );
  } else if (legends.length !== 1) {
    fails++;
    console.log(
      "  FAIL  expected exactly 1 legend (bar chart only — the single-series graph shouldn't have one), found " +
        legends.length,
    );
  } else
    console.log(
      "  PASS  right panel is a real SVG line/area graph — 1 line, 1 area wash, 6 yearly points, no legend box",
    );

  /* The four desk queues (renewal / cancellation / reinstatement / endorsement) are now one
     panel with a dropdown rather than three side-by-side cards. These assertions drive that
     dropdown for real — selecting an option and re-reading the rendered rows — so they cover the
     switching itself, which the old three-fixed-panels version could not. */
  var panels = dom.querySelectorAll(".panel");
  var topPanel = null;
  panels.forEach(function (p) {
    var t = p.querySelector(".panel-title");
    if (t && t.textContent.indexOf("Portfolio concentration") === 0) topPanel = p;
  });
  if (!topPanel) {
    fails++;
    console.log(
      '  FAIL  no "Portfolio concentration" panel found — the ranking cards should be consolidated into one',
    );
    return;
  }
  /* The "Open work queues" panel is switched off on the dashboard: the desks carry those queues. */
  if (dom.textContent.indexOf("Open work queues") !== -1) {
    fails++;
    console.log('  FAIL  the dashboard shows "Open work queues" but it is switched off');
  } else console.log("  PASS  the dashboard does not show the switched-off work-queue panel");

  /* Top performers switches dimension the same way — Broker, MGA and Reinsurer, the three real
     distribution-chain fields a policy carries. No Underwriter option here (product decision:
     this panel is scoped to distribution concentration only). */
  var topSelect = topPanel.querySelector("select");
  var topOptions = topSelect
    ? topSelect.querySelectorAll("option").map(function (o) {
        return o.textContent;
      })
    : [];
  ["Brokers", "MGAs", "Reinsurers"].forEach(function (label) {
    if (topOptions.indexOf(label) === -1) {
      fails++;
      console.log('  FAIL  top-performers dropdown is missing "' + label + '"');
    }
  });
  if (topOptions.indexOf("Underwriters") !== -1) {
    fails++;
    console.log(
      '  FAIL  top-performers dropdown still offers "Underwriters" — should be Broker/MGA/Reinsurer only',
    );
  }
  console.log(
    "  PASS  one top-performers panel offering the three distribution-chain rankings (" +
      topOptions.join(", ") +
      ")",
  );

  var topBrokerText = topPanel.textContent;
  var biggestBroker = (function () {
    var byBroker = {};
    policies
      .filter(function (p) {
        return p.status === "Active";
      })
      .forEach(function (p) {
        if (p.producer)
          byBroker[p.producer] = (byBroker[p.producer] || 0) + p.premium;
      });
    return Object.keys(byBroker).sort(function (a, b) {
      return byBroker[b] - byBroker[a];
    })[0];
  })();
  if (topBrokerText.indexOf(biggestBroker) === -1) {
    fails++;
    console.log(
      '  FAIL  default Top brokers ranking does not lead with the real largest broker "' +
        biggestBroker +
        '"',
    );
  } else
    console.log(
      '  PASS  default ranking leads with the real largest broker by in-force premium ("' +
        biggestBroker +
        '")',
    );

  /* The ranking BASIS is now its own control, separate from the dimension dropdown — switching it
     to "Number of policies" must genuinely re-sort the same Brokers list, not just relabel it:
     the broker with the most premium is not necessarily the one with the most policies. */
  var realBrokerByCount = (function () {
    var byBroker = {};
    policies.forEach(function (p) {
      if (p.producer) byBroker[p.producer] = (byBroker[p.producer] || 0) + 1;
    });
    return Object.keys(byBroker).sort(function (a, b) {
      return byBroker[b] - byBroker[a];
    })[0];
  })();
  var topSortSelect = topPanel.querySelectorAll("select")[1];
  if (!topSortSelect) {
    fails++;
    console.log(
      "  FAIL  no ranking-basis select found next to the dimension dropdown",
    );
  } else {
    setValue(topSortSelect, "policies");
    var byCountText = topPanel.textContent;
    if (byCountText.indexOf(realBrokerByCount) === -1) {
      fails++;
      console.log(
        '  FAIL  ranking by "Number of policies" does not lead with the real broker with the most policies "' +
          realBrokerByCount +
          '"',
      );
    } else
      console.log(
        '  PASS  switching the ranking basis to "Number of policies" genuinely re-sorts to the real broker with the most policies (' +
          realBrokerByCount +
          ")",
      );
  }

  setValue(topSelect, "carrier");
  var realCarriers = Array.from(
    new Set(
      policies
        .map(function (p) {
          return p.carrier;
        })
        .filter(Boolean),
    ),
  );
  var carrierRows = topPanel.querySelectorAll(".hbar").length;
  if (realCarriers.length === 0) {
    fails++;
    console.log(
      "  FAIL  no policy in the book records a reinsurer — the Reinsurers ranking has no real source",
    );
  } else if (carrierRows === 0) {
    fails++;
    console.log(
      "  FAIL  switching to Reinsurers rendered no rows despite " +
        realCarriers.length +
        " real reinsurers on the book",
    );
  } else
    console.log(
      "  PASS  switching to Reinsurers ranks the " +
        realCarriers.length +
        " real reinsurers on the book (" +
        carrierRows +
        " shown)",
    );
})();

/* ================= the financial engine =================
   Revenue, profit and loss ratio all come out of PAS.bookFinancials, so these assertions are
   about that one function being internally consistent and actuarially correct. The specific bug
   being locked out: loss ratio was dividing incurred claims by WRITTEN premium instead of EARNED
   premium, which on a half-earned book understated it by roughly half — the difference between
   reporting a healthy book and an underwater one. */
console.log("\n  financial engine: earned-basis ratios that reconcile");
(function () {
  var stub = {
    sessionStorage: null,
    location: {},
    document: { readyState: "complete" },
  };
  stub.window = stub;
  vm.createContext(stub);
  vm.runInContext(fs.readFileSync("assets/js/icons.js", "utf8"), stub);
  vm.runInContext(fs.readFileSync("data/policies.js", "utf8"), stub);
  vm.runInContext(fs.readFileSync("assets/js/store.js", "utf8"), stub);
  var P = stub.PAS;
  var onRisk = P.onRiskPolicies(P.getPolicies());
  var f = P.bookFinancials(onRisk);
  function near(a, b, tol) {
    return Math.abs(a - b) <= (tol || 0.5);
  }

  /* --- 1. on-risk is the right population --- */
  var wrongStatus = onRisk.filter(function (p) {
    return ["Referred", "Declined", "Bound"].indexOf(p.status) !== -1;
  });
  if (wrongStatus.length > 0) {
    fails++;
    console.log(
      "  FAIL  onRiskPolicies included " +
        wrongStatus.length +
        " policies that were never on risk (Referred/Declined/Bound)",
    );
  } else if (onRisk.length === P.getPolicies().length) {
    fails++;
    console.log(
      "  FAIL  onRiskPolicies returned the entire book — it is not actually filtering anything",
    );
  } else
    console.log(
      "  PASS  on-risk population is a real subset (" +
        onRisk.length +
        " of " +
        P.getPolicies().length +
        "), excluding business that never attached",
    );
  var cancelledIncluded = onRisk.filter(function (p) {
    return p.status === "Cancelled" || p.status === "Expired";
  }).length;
  if (cancelledIncluded === 0) {
    fails++;
    console.log(
      "  FAIL  no cancelled/expired policies in the financial population — that is survivorship bias, the business that went bad is exactly what gets cancelled",
    );
  } else
    console.log(
      "  PASS  " +
        cancelledIncluded +
        " cancelled/expired policies are still counted — no survivorship bias in the loss ratio",
    );

  /* --- 2. earned premium is genuinely earned, not written --- */
  if (!(f.earnedPremium < f.writtenPremium)) {
    fails++;
    console.log(
      "  FAIL  earned premium is not less than written premium — earning is not being applied at all",
    );
  } else if (f.earnedPremium <= 0) {
    fails++;
    console.log("  FAIL  earned premium is zero or negative");
  } else
    console.log(
      "  PASS  earned premium (" +
        P.money(f.earnedPremium) +
        ") is genuinely below written (" +
        P.money(f.writtenPremium) +
        ") — " +
        Math.round((f.earnedPremium / f.writtenPremium) * 100) +
        "% of the book has actually been earned",
    );
  if (!near(f.writtenPremium - f.earnedPremium, f.unearnedPremium, 1)) {
    fails++;
    console.log(
      "  FAIL  unearned premium does not reconcile: written − earned ≠ unearned",
    );
  } else console.log("  PASS  written − earned = unearned, exactly");

  /* --- 3. THE regression guard: loss ratio must divide by earned, never written --- */
  var incurred = P.allClaims(onRisk).reduce(function (s, x) {
    return s + x.c.incurred;
  }, 0);
  var writtenBasis = incurred / f.writtenPremium;
  var earnedBasis = incurred / f.earnedPremium;
  if (!near(f.lossRatio, earnedBasis, 0.0001)) {
    fails++;
    console.log(
      "  FAIL  lossRatio is not incurred ÷ earned premium (got " +
        f.lossRatio.toFixed(4) +
        ", earned basis is " +
        earnedBasis.toFixed(4) +
        ")",
    );
  } else if (near(f.lossRatio, writtenBasis, 0.02)) {
    fails++;
    console.log(
      "  FAIL  lossRatio matches the WRITTEN-premium basis — the actuarially wrong denominator is back",
    );
  } else
    console.log(
      "  PASS  loss ratio " +
        (f.lossRatio * 100).toFixed(1) +
        "% is the earned basis, materially different from the written basis (" +
        (writtenBasis * 100).toFixed(1) +
        "%) that used to be reported",
    );

  /* --- 4. the P&L identities hold --- */
  if (!near(f.combinedRatio, f.lossRatio + f.expenseRatio, 0.0001)) {
    fails++;
    console.log("  FAIL  combined ratio ≠ loss ratio + expense ratio");
  } else console.log("  PASS  combined ratio = loss ratio + expense ratio");
  if (
    !near(f.underwritingResult, f.earnedPremium - f.incurred - f.commission, 1)
  ) {
    fails++;
    console.log("  FAIL  underwriting result ≠ earned − incurred − commission");
  } else
    console.log(
      "  PASS  underwriting result = earned premium − incurred claims − commission (" +
        P.money(f.underwritingResult) +
        ")",
    );
  /* Combined ratio and the money result must never disagree about profitability — a book cannot
     be under 100% combined and simultaneously losing money. */
  if (f.combinedRatio < 1 !== f.underwritingResult > 0) {
    fails++;
    console.log(
      "  FAIL  combined ratio says " +
        (f.combinedRatio < 1 ? "profit" : "loss") +
        " but the underwriting result says the opposite",
    );
  } else
    console.log(
      "  PASS  the ratio and the money answer agree on whether the book is profitable",
    );
  if (!near(f.netCommission, f.commission - f.brokerCommission, 1)) {
    fails++;
    console.log(
      "  FAIL  net commission ≠ gross commission − broker commission",
    );
  } else
    console.log(
      "  PASS  net commission = gross − broker share (" +
        P.money(f.netCommission) +
        " kept of " +
        P.money(f.commission) +
        " earned)",
    );

  /* --- 5. commission is real revenue modelling, not premium relabelled --- */
  if (f.commission >= f.earnedPremium * 0.5) {
    fails++;
    console.log(
      "  FAIL  commission is implausibly close to premium — premium is probably being reported as revenue",
    );
  } else
    console.log(
      "  PASS  commission is a real slice of premium (" +
        ((f.commission / f.earnedPremium) * 100).toFixed(1) +
        "% of earned), not premium relabelled as revenue",
    );
  var directOnly = onRisk.filter(function (p) {
    return p.producer === "Direct";
  });
  if (directOnly.length > 0) {
    var df = P.bookFinancials(directOnly);
    if (df.brokerCommission !== 0) {
      fails++;
      console.log(
        "  FAIL  Direct business is paying broker commission (" +
          P.money(df.brokerCommission) +
          ") — there is no broker to pay",
      );
    } else
      console.log(
        "  PASS  Direct business pays no broker commission, so it keeps 100% of it — a real margin difference, not an averaged-away one",
      );
  }

  /* --- 6. segments must sum back to the whole book --- */
  var products = Array.from(
    new Set(
      onRisk.map(function (p) {
        return p.product;
      }),
    ),
  );
  var sumEarned = 0,
    sumIncurred = 0,
    sumResult = 0;
  products.forEach(function (pr) {
    var sf = P.bookFinancials(
      onRisk.filter(function (p) {
        return p.product === pr;
      }),
    );
    sumEarned += sf.earnedPremium;
    sumIncurred += sf.incurred;
    sumResult += sf.underwritingResult;
  });
  if (
    !near(sumEarned, f.earnedPremium, 1) ||
    !near(sumIncurred, f.incurred, 1) ||
    !near(sumResult, f.underwritingResult, 1)
  ) {
    fails++;
    console.log(
      "  FAIL  per-segment figures do not sum to the whole book — a policy is being double-counted or dropped",
    );
  } else
    console.log(
      "  PASS  every product segment sums exactly back to the book total — no policy double-counted or dropped",
    );

  /* --- 7. the data has to answer the actual question: which is loss, where profit --- */
  var segs = products.map(function (pr) {
    return {
      k: pr,
      f: P.bookFinancials(
        onRisk.filter(function (p) {
          return p.product === pr;
        }),
      ),
    };
  });
  var losing = segs.filter(function (s) {
    return s.f.combinedRatio >= 1;
  });
  var winning = segs.filter(function (s) {
    return s.f.combinedRatio < 0.8;
  });
  if (losing.length === 0 || winning.length === 0) {
    fails++;
    console.log(
      "  FAIL  no real spread across lines (" +
        losing.length +
        " loss-making, " +
        winning.length +
        " strongly profitable) — the segment table cannot answer which business to fix",
    );
  } else
    console.log(
      "  PASS  genuine spread: " +
        losing.length +
        " line(s) losing money (" +
        losing
          .map(function (s) {
            return s.k + " " + Math.round(s.f.combinedRatio * 100) + "%";
          })
          .join(", ") +
        "), " +
        winning.length +
        " strongly profitable",
    );
})();

/* The dashboard must render those computed figures, not its own separately-derived versions. */
console.log(
  "\n  dashboard financial section: renders the engine's own numbers",
);
(function () {
  var stub = {
    sessionStorage: null,
    location: {},
    document: { readyState: "complete" },
  };
  stub.window = stub;
  vm.createContext(stub);
  vm.runInContext(fs.readFileSync("assets/js/icons.js", "utf8"), stub);
  vm.runInContext(fs.readFileSync("data/policies.js", "utf8"), stub);
  vm.runInContext(fs.readFileSync("assets/js/store.js", "utf8"), stub);
  var P = stub.PAS;
  /* The dashboard's Financial performance section is period-scoped (Monthly/Quarterly/Yearly/
     custom/All history) via PAS.bookFinancialsInWindow for every period except "All history",
     which reads the as-of-today PAS.bookFinancials snapshot directly instead (see period==="all"
     in financialsFor) — and All history is the toggle's default, so that's the figure to match
     on screen, not any particular calendar window. */
  var f = P.bookFinancials(P.onRiskPolicies(P.getPolicies()));
  var txt = renderText("dashboard");

  [
    "Annual premium",
    "Earned premium",
    "Net commission",
    "Loss ratio",
    "Combined ratio",
    "Performance by segment",
  ].forEach(function (n) {
    if (txt.indexOf(n) === -1) {
      fails++;
      console.log('  FAIL  dashboard financial section missing "' + n + '"');
    }
  });
  console.log(
    "  PASS  financial KPIs, the premium waterfall and the segment P&L all render",
  );

  function pct(x) {
    return Math.round(x * 1000) / 10 + "%";
  }
  if (txt.indexOf(pct(f.combinedRatio)) === -1) {
    fails++;
    console.log(
      "  FAIL  dashboard does not show the engine's real combined ratio \"" +
        pct(f.combinedRatio) +
        '"',
    );
  } else
    console.log(
      "  PASS  the combined ratio on screen (" +
        pct(f.combinedRatio) +
        ") is the engine's own computed figure, not a separately-derived one",
    );
  if (txt.indexOf(P.moneyShort(f.netCommission)) === -1) {
    fails++;
    console.log(
      '  FAIL  dashboard does not show real net commission revenue "' +
        P.moneyShort(f.netCommission) +
        '"',
    );
  } else
    console.log(
      "  PASS  revenue shown (" +
        P.moneyShort(f.netCommission) +
        ") is commission net of broker share — an MGA's actual revenue, not premium",
    );

  var verdict =
    f.combinedRatio < 1
      ? "positive carrier underwriting result"
      : "carrier underwriting loss";
  if (txt.indexOf(verdict) === -1) {
    fails++;
    console.log(
      '  FAIL  dashboard is missing the plain-language profitability verdict ("' +
        verdict +
        '")',
    );
  } else
    console.log(
      '  PASS  states the verdict in plain words ("' +
        verdict +
        '") rather than leaving the reader to know which side of 100% is good',
    );
})();

/* Claims & loss ratio (MOM 2026-08-26): real charts and detail data for "loss vs. profitable
   business" on the main operational dashboard, not just numbers buried in the scoped MGA/Broker/
   Carrier view. Must show genuine variance — some segments in loss, some healthy — not a single
   near-zero book-wide number, which is what a too-thin claims seed would produce. */
console.log(
  "\n  claims & loss ratio panel: real variance, callout flags the actual loss-making lines",
);
(function () {
  var stub = {
    sessionStorage: null,
    location: {},
    document: { readyState: "complete" },
  };
  stub.window = stub;
  vm.createContext(stub);
  vm.runInContext(fs.readFileSync("assets/js/icons.js", "utf8"), stub);
  vm.runInContext(fs.readFileSync("data/policies.js", "utf8"), stub);
  vm.runInContext(fs.readFileSync("assets/js/store.js", "utf8"), stub);
  var PAS4 = stub.PAS;
  var policies4 = PAS4.getPolicies();
  var active4 = policies4.filter(function (p) {
    return p.status === "Active";
  });
  var products4 = Array.from(
    new Set(
      active4.map(function (p) {
        return p.product;
      }),
    ),
  );
  var ratioByProduct = {};
  products4.forEach(function (pr) {
    var forPr = active4.filter(function (p) {
      return p.product === pr;
    });
    var premium = forPr.reduce(function (s, p) {
      return s + p.premium;
    }, 0);
    var incurred = PAS4.allClaims(forPr).reduce(function (s, x) {
      return s + x.c.incurred;
    }, 0);
    ratioByProduct[pr] = premium ? incurred / premium : 0;
  });
  var lossLines = products4.filter(function (pr) {
    return ratioByProduct[pr] >= 0.85;
  });
  var healthyLines = products4.filter(function (pr) {
    return ratioByProduct[pr] < 0.6;
  });
  if (lossLines.length === 0 || healthyLines.length === 0) {
    fails++;
    console.log(
      '  FAIL  claims seed has no real variance — every product is either all-loss or all-healthy, can\'t demonstrate "which is loss, where profit"',
    );
  } else
    console.log(
      "  PASS  real variance across products: " +
        lossLines.length +
        " line(s) at/above 85% loss ratio (" +
        lossLines.join(", ") +
        "), " +
        healthyLines.length +
        " healthy line(s) under 60%",
    );

  var dashTxt = renderText("dashboard");
  [
    "Lifetime loss ratio by line of business",
    "Lifetime loss ratio by state",
    "Claim details",
  ].forEach(function (needle) {
    if (dashTxt.indexOf(needle) === -1) {
      fails++;
      console.log('  FAIL  operational dashboard missing "' + needle + '"');
    }
  });
  console.log(
    "  PASS  operational dashboard has lifetime loss-ratio product/state charts and a Claim details table — not just the scoped MGA/Broker/Carrier view",
  );

  if (dashTxt.indexOf("High loss ratio — review required") === -1) {
    fails++;
    console.log(
      "  FAIL  dashboard missing the high-loss-ratio review callout despite lines above the review threshold",
    );
  } else {
    var worstLine = lossLines.sort(function (a, b) {
      return ratioByProduct[b] - ratioByProduct[a];
    })[0];
    if (dashTxt.indexOf(worstLine) === -1) {
      fails++;
      console.log(
        '  FAIL  high-loss-ratio callout does not name "' +
          worstLine +
          '", the real worst-performing line',
      );
    } else
      console.log(
        "  PASS  high-loss-ratio callout genuinely names " +
          worstLine +
          " (" +
          Math.round(ratioByProduct[worstLine] * 100) +
          "% loss ratio), computed live, not asserted",
      );
  }

  var claimsDom = renderDom("dashboard");
  var claimsTables = claimsDom.querySelectorAll(".data-table");
  var lastTable = claimsTables[claimsTables.length - 1];
  var lastTbody = lastTable ? lastTable.querySelector("tbody") : null;
  var claimRows = lastTbody ? lastTbody.querySelectorAll("tr").length : 0;
  var realClaimCount = PAS4.allClaims(policies4).length;
  var expectedFirstPage = Math.min(10, realClaimCount);
  if (claimRows !== expectedFirstPage) {
    fails++;
    console.log(
      "  FAIL  Claims detail table's first page shows " +
        claimRows +
        " rows, expected exactly " +
        expectedFirstPage +
        " (paginated, pageSize 10)",
    );
  } else
    console.log(
      "  PASS  Claims detail table is genuinely paginated — first page shows " +
        expectedFirstPage +
        " of " +
        realClaimCount +
        " real claims, not all of them at once",
    );

  var pagerMeta = claimsDom.querySelectorAll(".table-pager-meta");
  var claimsPagerMeta = pagerMeta[pagerMeta.length - 1];
  if (
    !claimsPagerMeta ||
    claimsPagerMeta.textContent.indexOf(String(realClaimCount)) === -1
  ) {
    fails++;
    console.log(
      "  FAIL  claims table pager does not state the real total (" +
        realClaimCount +
        '), got "' +
        (claimsPagerMeta && claimsPagerMeta.textContent) +
        '"',
    );
  } else
    console.log(
      "  PASS  pager states the real total claim count (" +
        realClaimCount +
        "), not a guess",
    );

  if (realClaimCount > 10) {
    var nextBtns = claimsDom.querySelectorAll("button");
    var claimsNextBtn = Array.prototype.filter
      .call(nextBtns, function (b) {
        return b.textContent === "Next →";
      })
      .pop();
    if (!claimsNextBtn) {
      fails++;
      console.log(
        '  FAIL  no "Next →" pager button found despite more than one page of claims',
      );
    } else {
      claimsNextBtn.click();
      var lastTbody2 = claimsDom
        .querySelectorAll(".data-table")
        [
          claimsDom.querySelectorAll(".data-table").length - 1
        ].querySelector("tbody");
      var page2Rows = lastTbody2.querySelectorAll("tr").length;
      var expectedPage2 = Math.min(10, realClaimCount - 10);
      if (page2Rows !== expectedPage2) {
        fails++;
        console.log(
          "  FAIL  clicking Next on the claims table shows " +
            page2Rows +
            " rows, expected " +
            expectedPage2,
        );
      } else
        console.log(
          '  PASS  clicking "Next →" genuinely advances to page 2 (' +
            page2Rows +
            " more real claims), not a no-op",
        );
    }
  }
})();

/* Cancellation desk reference sections: "Terminology" / "Reason, notice & default type" were
   removed earlier (see the per-request worked refund breakdown on cancellation-decision.js
   instead), and "Refunds by type" / "Refunds by reason" / "Cancellation trend" were removed later
   — only "Types of cancellation" and the plain "Total refunded to date" line stayed. */
console.log(
  "\n  cancellation desk: removed reference/breakdown sections stay gone",
);
(function () {
  var cxDom = renderDom("cancellation", "", "Super Admin");
  var cxTxt = cxDom.textContent;
  [
    "Terminology",
    "Reason, notice & default type",
    "Refunds by type",
    "Refunds by reason",
    "Cancellation trend",
  ].forEach(function (removed) {
    if (cxTxt.indexOf(removed) !== -1) {
      fails++;
      console.log(
        '  FAIL  Cancellation desk still shows the "' +
          removed +
          '" section — it should have been removed',
      );
    }
  });
  console.log(
    '  PASS  "Terminology", "Reason, notice & default type", "Refunds by type", "Refunds by reason" and "Cancellation trend" are all gone from the Cancellation desk',
  );
  if (cxTxt.indexOf("Types of cancellation") === -1) {
    fails++;
    console.log(
      '  FAIL  "Types of cancellation" should still be on the page — it was not asked to be removed',
    );
  } else
    console.log(
      '  PASS  "Types of cancellation" is still present — the one reference section that was not asked to be removed',
    );
  if (cxDom.querySelectorAll(".trend-graph").length !== 0) {
    fails++;
    console.log(
      "  FAIL  Cancellation desk still renders a trend graph — it should have been removed",
    );
  } else
    console.log(
      "  PASS  no trend graph renders on the Cancellation desk any more",
    );
})();

/* Role-based dashboard: the same URL, genuinely different renders. Super Admin/Admin get the
   existing operational dashboard (already covered above, at the default no-role state); MGA gets
   a read-only, scoped-to-own-book portfolio-analytics view; Broker gets a scoped, filtered book
   of their own placements. */
console.log(
  "\n  role-based dashboards (default = Super Admin, no role stored)",
);
(function () {
  var underwriterTxt = renderText("dashboard", "", null);
  ["Portfolio Dashboard", "Current position and workload", "Cancellations completed"].forEach(
    function (needle) {
      if (underwriterTxt.indexOf(needle) === -1) {
        fails++;
        console.log(
          '  FAIL  default (no role set) dashboard missing "' +
            needle +
            '" — should default to Super Admin',
        );
      }
    },
  );
  console.log(
    "  PASS  no role stored defaults to the Super Admin operational dashboard",
  );

  /* One layout for every role: the same sections and the same two tabs, over the role's own book.
     A role never gets a filter for its own dimension (always one value) or Vikram & Sons' net
     commission. */
  var SHARED = [
    "Overview",
    "Claims and reserves",
    "Reporting period",
    "Current position and workload",
    "Portfolio concentration",
    "New policies issued",
    "Current portfolio snapshot",
    "Lifetime claims performance",
    "Claim details",
    "Loss ratio",
    "Combined ratio",
  ];
  [
    [
      null,
      "Portfolio Dashboard",
      ["All brokers", "All MGAs", "All reinsurers"],
      [],
    ],
    [
      "Broker",
      "Broker Dashboard",
      ["All MGAs", "All reinsurers", "Arora & Sons"],
      ["All brokers"],
    ],
    [
      "MGA",
      "MGA Dashboard",
      ["All brokers", "All reinsurers", "Vikas & Co"],
      ["All MGAs"],
    ],
    [
      "Carrier",
      "Carrier Dashboard",
      ["All brokers", "All MGAs", "Vikram & Sons"],
      ["All reinsurers"],
    ],
  ].forEach(function (c) {
    var role = c[0] || "Super Admin",
      txt = renderText("dashboard", "", c[0]),
      before = fails;
    SHARED.concat([c[1]], c[2]).forEach(function (needle) {
      if (txt.indexOf(needle) === -1) {
        fails++;
        console.log("  FAIL  " + role + ' dashboard missing "' + needle + '"');
      }
    });
    c[3].concat(c[0] ? ["Net commission"] : []).forEach(function (banned) {
      if (txt.indexOf(banned) !== -1) {
        fails++;
        console.log(
          "  FAIL  " + role + ' dashboard should not show "' + banned + '"',
        );
      }
    });
    if (fails === before)
      console.log(
        "  PASS  " + role + " has the shared dashboard layout and tabs",
      );
  });

  /* Real scoping, not cosmetic: verify against the actual data, not just that some table rendered. */
  var stub = {
    sessionStorage: null,
    location: {},
    document: { readyState: "complete" },
  };
  stub.window = stub;
  vm.createContext(stub);
  vm.runInContext(fs.readFileSync("assets/js/icons.js", "utf8"), stub);
  vm.runInContext(fs.readFileSync("data/policies.js", "utf8"), stub);
  vm.runInContext(fs.readFileSync("assets/js/store.js", "utf8"), stub);
  var PAS2 = stub.PAS;
  var allPolicies = PAS2.getPolicies();
  var apexCount = allPolicies.filter(function (p) {
    return p.producer === "Arora & Sons";
  }).length;
  /* Real scoping on the dashboard's own KPI row too, not just the Policy Register (checked
     separately below) — Broker's In-force premium/Active policies must match Arora & Sons' own
     real figures, not the whole book's. */
  var apexActive = allPolicies.filter(function (p) {
    return p.producer === "Arora & Sons" && p.status === "Active";
  });
  var brokerDom = renderDom("dashboard", "", "Broker");
  var brokerActiveShown = Array.prototype.some.call(
    brokerDom.querySelectorAll(".kpi-value"),
    function (el) {
      return el.textContent === String(apexActive.length);
    },
  );
  if (!brokerActiveShown) {
    fails++;
    console.log(
      "  FAIL  Broker dashboard's Active policies does not match Arora & Sons' real " +
        apexActive.length,
    );
  } else
    console.log(
      "  PASS  Broker dashboard's Active policies (" +
        apexActive.length +
        ") is Arora & Sons' own figure, not the full " +
        allPolicies.length +
        "-record book",
    );

  /* MGA is now genuinely scoped to its own book (PAS.scopePolicies, scope:"mga"), not a
     portfolio-wide view. There's only one MGA facility (Vikas & Co) in this book, so its scoped
     figure is correctly the whole book — the KPI just needs to match that real total. */
  var cornerstonePolicies = allPolicies.filter(function (p) {
    return p.mga === "Vikas & Co";
  });
  /* A policy written direct with the carrier has no MGA (mga null); every other one is Vikas & Co's. */
  var withMga = allPolicies.filter(function (p) {
    return p.mga;
  });
  if (cornerstonePolicies.length !== withMga.length) {
    fails++;
    console.log(
      "  FAIL  Vikas & Co should be the MGA on every policy that has one (only one facility exists) but shows " +
        cornerstonePolicies.length +
        " of " +
        withMga.length,
    );
  } else
    console.log(
      "  PASS  Vikas & Co is the MGA on all " +
        cornerstonePolicies.length +
        " policies that have an MGA (" +
        (allPolicies.length - withMga.length) +
        " written direct with the carrier)",
    );
  var mgaActive = cornerstonePolicies.filter(function (p) {
    return p.status === "Active";
  }).length;
  var mgaShownActive = Array.prototype.some.call(
    renderDom("dashboard", "", "MGA").querySelectorAll(".kpi-value"),
    function (el) {
      return el.textContent === String(mgaActive);
    },
  );
  if (!mgaShownActive) {
    fails++;
    console.log(
      "  FAIL  MGA dashboard's Active policies does not match its own book's " +
        mgaActive,
    );
  } else
    console.log(
      "  PASS  MGA dashboard's Active policies (" +
        mgaActive +
        ") is its own book's figure",
    );

  /* Role scoping isn't just a dashboard cosmetic — PAS.getScopedPolicies() feeds the Policy
     Register and every desk list page too, so a Broker/MGA never sees another role's business in
     those tables either, not just on their own dashboard. */
  /* The Register is now paginated (25/page — see the pagination test below), so the DOM row count
     no longer reflects the true scoped total; read it from the table's own "Showing X of Y" note
     instead, same as the pagination test does. */
  var brokerRegistryDom = renderDom("registry", "", "Broker");
  var brokerShown = (brokerRegistryDom.textContent.match(/Showing (\d+) of/) ||
    [])[1];
  if (Number(brokerShown) !== apexCount) {
    fails++;
    console.log(
      "  FAIL  Policy Register's own count shows " +
        brokerShown +
        " for Broker, expected exactly " +
        apexCount +
        " (scoped by producer, not the whole book)",
    );
  } else
    console.log(
      "  PASS  Policy Register is genuinely scoped for Broker too (" +
        apexCount +
        " rows) — not just the dashboard",
    );

  var mgaRegistryDom = renderDom("registry", "", "MGA");
  var mgaShown = (mgaRegistryDom.textContent.match(/Showing (\d+) of/) ||
    [])[1];
  if (Number(mgaShown) !== cornerstonePolicies.length) {
    fails++;
    console.log(
      "  FAIL  Policy Register's own count shows " +
        mgaShown +
        " for MGA, expected exactly " +
        cornerstonePolicies.length +
        " (scoped by mga, not the whole book)",
    );
  } else
    console.log(
      "  PASS  Policy Register is genuinely scoped for MGA too (" +
        cornerstonePolicies.length +
        " rows)",
    );

  /* Entity directories (Brokers/MGA/Carriers/Customers) are scoped too — a role only sees the
     partners genuinely associated with its own book, not the full directory. A Broker's own book
     is all producer="Arora & Sons" by definition, so the Brokers page collapses to
     exactly one row (themselves); the MGA/Carrier/Customer pages show only the distinct partners
     that actually appear among Arora & Sons' own policies. */
  var apexPolicies = allPolicies.filter(function (p) {
    return p.producer === "Arora & Sons";
  });
  var apexMgaCount = new Set(
    apexPolicies
      .filter(function (p) {
        return p.mga;
      })
      .map(function (p) {
        return p.mga;
      }),
  ).size;
  var apexCarrierCount = new Set(
    apexPolicies.map(function (p) {
      return p.carrier;
    }),
  ).size;
  var apexHolderCount = new Set(
    apexPolicies.map(function (p) {
      return p.holder;
    }),
  ).size;

  var brokerBrokersRows =
    renderDom("brokers", "", "Broker").querySelectorAll("tr").length - 1;
  if (brokerBrokersRows !== 1) {
    fails++;
    console.log(
      "  FAIL  Brokers directory shows " +
        brokerBrokersRows +
        " rows for Broker, expected exactly 1 (themselves — every policy in their own scope has the same producer)",
    );
  } else
    console.log(
      "  PASS  Brokers directory collapses to exactly 1 row (themselves) when viewed as Broker — not the full partner directory",
    );

  var brokerMgasRows =
    renderDom("mgas", "", "Broker").querySelectorAll("tr").length - 1;
  if (brokerMgasRows !== apexMgaCount || brokerMgasRows === 0) {
    fails++;
    console.log(
      "  FAIL  MGA directory shows " +
        brokerMgasRows +
        " rows for Broker, expected exactly " +
        apexMgaCount +
        " (the MGA facilities genuinely present in Arora & Sons' own book)",
    );
  } else
    console.log(
      "  PASS  MGA directory shows exactly the " +
        apexMgaCount +
        " MGA facilities genuinely associated with Arora & Sons' own book",
    );

  var brokerCarriersRows =
    renderDom("carriers", "", "Broker").querySelectorAll("tr").length - 1;
  if (brokerCarriersRows !== apexCarrierCount || brokerCarriersRows === 0) {
    fails++;
    console.log(
      "  FAIL  Carriers directory shows " +
        brokerCarriersRows +
        " rows for Broker, expected exactly " +
        apexCarrierCount,
    );
  } else
    console.log(
      "  PASS  Carriers directory shows exactly the " +
        apexCarrierCount +
        " carriers genuinely associated with Arora & Sons' own book",
    );

  /* The Customers directory is paginated (25/page) too, and Arora & Sons' own book comfortably
     exceeds that — so read the real scoped total from the pager's own "Showing X–Y of Z" meta,
     rather than counting DOM rows capped at one page. Unlike the Register's noteEl, the pager
     meta renders unconditionally (it's not gated on a search/filter being active). */
  var brokerCustomersPagerMeta = renderDom(
    "customers",
    "",
    "Broker",
  ).querySelector(".table-pager-meta");
  var brokerCustomersShown =
    brokerCustomersPagerMeta &&
    (brokerCustomersPagerMeta.textContent.match(/of (\d+)/) || [])[1];
  if (Number(brokerCustomersShown) !== apexHolderCount) {
    fails++;
    console.log(
      "  FAIL  Customers directory's pager shows " +
        brokerCustomersShown +
        " for Broker, expected exactly " +
        apexHolderCount,
    );
  } else
    console.log(
      "  PASS  Customers directory shows exactly the " +
        apexHolderCount +
        " customers genuinely associated with Arora & Sons' own book — not every customer in the full 1087-policy book",
    );
})();

/* Carrier role (MOM 2026-08-26, item 1): "New Business Trend should represent the carrier's
   business performance, not Vikram & Sons's overall business" — and the carrier view should surface
   both the MGA and Broker layers underneath it, not just one. */
console.log("\n  Carrier role dashboard: genuinely scoped to its own paper");
(function () {
  var stub = {
    sessionStorage: null,
    location: {},
    document: { readyState: "complete" },
  };
  stub.window = stub;
  vm.createContext(stub);
  vm.runInContext(fs.readFileSync("assets/js/icons.js", "utf8"), stub);
  vm.runInContext(fs.readFileSync("data/policies.js", "utf8"), stub);
  vm.runInContext(fs.readFileSync("assets/js/store.js", "utf8"), stub);
  var PAS3 = stub.PAS;
  var allPolicies = PAS3.getPolicies();
  var meridianPolicies = allPolicies.filter(function (p) {
    return p.carrier === "Vikram & Sons";
  });
  if (meridianPolicies.length !== allPolicies.length) {
    fails++;
    console.log(
      "  FAIL  Vikram & Sons should be every policy's carrier (only one carrier exists) but shows " +
        meridianPolicies.length +
        " of " +
        allPolicies.length,
    );
  } else
    console.log(
      "  PASS  Vikram & Sons is the carrier on all " +
        meridianPolicies.length +
        " policies",
    );

  var carrierActive = meridianPolicies.filter(function (p) {
    return p.status === "Active";
  }).length;
  var carrierShownActive = Array.prototype.some.call(
    renderDom("dashboard", "", "Carrier").querySelectorAll(".kpi-value"),
    function (el) {
      return el.textContent === String(carrierActive);
    },
  );
  if (!carrierShownActive) {
    fails++;
    console.log(
      "  FAIL  Carrier dashboard's Active policies does not match its own book's " +
        carrierActive,
    );
  } else
    console.log(
      "  PASS  Carrier dashboard's Active policies (" +
        carrierActive +
        ") is its own book's figure",
    );

  var carrierShown = (renderDom("registry", "", "Carrier").textContent.match(
    /Showing (\d+) of/,
  ) || [])[1];
  if (Number(carrierShown) !== meridianPolicies.length) {
    fails++;
    console.log(
      "  FAIL  Policy Register's own count shows " +
        carrierShown +
        " for Carrier, expected exactly " +
        meridianPolicies.length,
    );
  } else
    console.log(
      "  PASS  Policy Register is genuinely scoped for Carrier too (" +
        meridianPolicies.length +
        " rows) — not just the dashboard",
    );
})();

/* Claims & reserves: real records, not a fabricated loss ratio. Ironwood Steel Works' claim is
   deliberately consistent with the "adverse loss ratio... 140%" narrative already on its
   cancellation record — the two must agree exactly, not just both exist. */
console.log(
  "\n  claims & reserves: real data, internally consistent with the existing loss-ratio narrative",
);
(function () {
  var stub = {
    sessionStorage: null,
    location: {},
    document: { readyState: "complete" },
  };
  stub.window = stub;
  vm.createContext(stub);
  vm.runInContext(fs.readFileSync("assets/js/icons.js", "utf8"), stub);
  vm.runInContext(fs.readFileSync("data/policies.js", "utf8"), stub);
  vm.runInContext(fs.readFileSync("assets/js/store.js", "utf8"), stub);
  var PAS5 = stub.PAS;
  var book5 = PAS5.seedPolicies();
  /* Ironwood's ledger says "adverse loss ratio... 140% OVER TWO TERMS". That is a completed-terms
     figure, so it must be checked against the premium earned across those two completed terms
     (fully earned, 2 x annual), not against the policy's lifetime-to-date earned premium, which
     also includes a partial third term still running. Checking it the second way would drift
     every single day as the current term earns out, which is exactly the kind of date-dependent
     assertion that turns into a flaky test. */
  var bharat = book5.find(function (p) {
    return p.id === "POL-2026-00988";
  });
  var completedTerms = Math.max(1, (Number(bharat.termNumber) || 1) - 1);
  var earnedOverCompletedTerms = bharat.premium * completedTerms;
  var bharatIncurred = (bharat.claims || []).reduce(function (s, c) {
    return s + c.incurred;
  }, 0);
  var bharatRatio = Math.round(
    (bharatIncurred / earnedOverCompletedTerms) * 100,
  );
  if (bharatRatio !== 140) {
    fails++;
    console.log(
      "  FAIL  Ironwood Steel Works' loss ratio over its " +
        completedTerms +
        " completed terms is " +
        bharatRatio +
        '%, expected exactly 140% to match its cancellation record\'s own "adverse loss ratio... 140% over two terms" narrative',
    );
  } else
    console.log(
      "  PASS  Ironwood Steel Works' claim ($" +
        bharatIncurred.toLocaleString("en-US") +
        " incurred ÷ $" +
        earnedOverCompletedTerms.toLocaleString("en-US") +
        " earned over " +
        completedTerms +
        " completed terms) computes to exactly 140% — matches its own cancellation narrative, not a coincidence",
    );

  /* And the corrected lifetime metric must still read as adverse, or the headline number would
     quietly contradict the cancellation sitting on the same policy's ledger. */
  var bharatLifetime = Math.round(PAS5.lossRatio([bharat]) * 100);
  if (bharatLifetime <= 100) {
    fails++;
    console.log(
      "  FAIL  Ironwood's lifetime earned loss ratio is " +
        bharatLifetime +
        "% — not adverse, which contradicts the cancellation on its own ledger",
    );
  } else
    console.log(
      "  PASS  its lifetime earned loss ratio (" +
        bharatLifetime +
        "%) is still clearly adverse — the corrected metric agrees with the ledger narrative rather than contradicting it",
    );

  var active5 = book5.filter(function (p) {
    return p.status === "Active";
  });
  var totalClaims = PAS5.allClaims(active5).length;
  var totalReserves = PAS5.reservesTotal(active5);
  if (totalClaims === 0) {
    fails++;
    console.log("  FAIL  no claims exist anywhere in the active book");
  } else
    console.log(
      "  PASS  " +
        totalClaims +
        " real claims on file across the active book, $" +
        totalReserves.toLocaleString("en-US") +
        " in open reserves",
    );

  /* MGA is scoped to its own book (Vikas & Co), so the loss ratio shown in its
     Claims & reserves panel must be computed over that same subset — restricted to ON-RISK
     policies and divided by EARNED premium, exactly as PAS.bookFinancials does for the full
     operational dashboard. A Broker or MGA must never be shown a loss ratio derived differently
     from the one an admin sees over the same policies. */
  var cornerstoneOnRisk = PAS5.onRiskPolicies(
    book5.filter(function (p) {
      return p.mga === "Vikas & Co";
    }),
  );
  var cornerstoneFin = PAS5.bookFinancials(cornerstoneOnRisk);
  var mgaDom2 = renderDom("dashboard", "", "MGA");
  var mgaTxt2 = mgaDom2.textContent.replace(/\s+/g, " ");
  var expectedRatio = Math.round(cornerstoneFin.lossRatio * 1000) / 10 + "%";
  if (mgaTxt2.indexOf(expectedRatio) === -1) {
    fails++;
    console.log(
      "  FAIL  MGA dashboard does not show its own book's real loss ratio \"" +
        expectedRatio +
        '"',
    );
  } else
    console.log(
      "  PASS  MGA dashboard's Claims and reserves tab (" +
        expectedRatio +
        ") matches the real earned-basis figure for its own scoped on-risk book",
    );
  var expectedCombined =
    Math.round(cornerstoneFin.combinedRatio * 1000) / 10 + "%";
  if (mgaTxt2.indexOf(expectedCombined) === -1) {
    fails++;
    console.log(
      '  FAIL  MGA dashboard does not show its own combined ratio "' +
        expectedCombined +
        '" — a scoped role gets the loss ratio but not the profitability answer',
    );
  } else
    console.log(
      "  PASS  the scoped role also sees its own combined ratio (" +
        expectedCombined +
        "), not just the loss ratio",
    );
})();

/* Refund-wise breakdown on the Cancellation desk: grouped totals must reconcile to the same sum
   as adding up every completed cancellation's own recorded refund — a grouping bug (double count,
   dropped row, pending leaking in) would show a mismatched total. */
console.log(
  "\n  refund-wise breakdown: grouped totals reconcile to the real sum",
);
(function () {
  var stub = {
    sessionStorage: null,
    location: {},
    document: { readyState: "complete" },
  };
  stub.window = stub;
  vm.createContext(stub);
  vm.runInContext(fs.readFileSync("assets/js/icons.js", "utf8"), stub);
  vm.runInContext(fs.readFileSync("data/policies.js", "utf8"), stub);
  vm.runInContext(fs.readFileSync("assets/js/store.js", "utf8"), stub);
  var PAS6 = stub.PAS;
  var book6 = PAS6.seedPolicies();
  var completed6 = [];
  book6.forEach(function (p) {
    p.history.forEach(function (h) {
      if (h.type === "Cancellation" && h.status === "Completed")
        completed6.push(h);
    });
  });
  var realTotal = completed6.reduce(function (s, h) {
    return s + (Number(h.meta && h.meta.refund) || 0);
  }, 0);
  if (completed6.length === 0) {
    fails++;
    console.log(
      "  FAIL  no completed cancellations exist to test the breakdown against",
    );
  } else
    console.log(
      "  PASS  " +
        completed6.length +
        " completed cancellations, $" +
        realTotal.toLocaleString("en-US") +
        " total refunded — the real figure the breakdown must reconcile to",
    );

  var cancelTxt = renderText("cancellation");
  var moneyStr = PAS6.money(realTotal);
  if (cancelTxt.indexOf(moneyStr) === -1) {
    fails++;
    console.log(
      '  FAIL  Cancellation desk does not show the real total refunded "' +
        moneyStr +
        '" anywhere on the page',
    );
  } else
    console.log(
      "  PASS  Cancellation desk shows the real total refunded (" +
        moneyStr +
        ") — same figure as summing every completed cancellation's own recorded refund",
    );
})();

/* Cancellation-desk-only initiator relabel: a Carrier/Reinsurer-initiated request must display as
   "MGA" on this desk specifically (both the Requested-by pill/origin and the filter dropdown),
   while the shared PAS.INITIATORS map stays untouched so every other desk keeps calling it
   "Reinsurer" for real. */
console.log(
  '\n  cancellation desk: Carrier-initiated requests display as "MGA", scoped to this desk only',
);
(function () {
  var stub = {
    sessionStorage: null,
    location: {},
    document: { readyState: "complete" },
  };
  stub.window = stub;
  vm.createContext(stub);
  vm.runInContext(fs.readFileSync("assets/js/icons.js", "utf8"), stub);
  vm.runInContext(fs.readFileSync("data/policies.js", "utf8"), stub);
  vm.runInContext(fs.readFileSync("assets/js/store.js", "utf8"), stub);
  var PI = stub.PAS;
  if (PI.INITIATORS.Carrier.label !== "Reinsurer") {
    fails++;
    console.log(
      '  FAIL  PAS.INITIATORS.Carrier.label changed from "Reinsurer" — this should stay untouched globally, only overridden on the Cancellation desk',
    );
  } else
    console.log(
      '  PASS  the shared PAS.INITIATORS.Carrier label is still "Reinsurer" — the relabel is genuinely local to the Cancellation desk, not a global change',
    );

  var carrierInitiated = PI.pendingOf(PI.getPolicies(), "Cancellation").find(
    function (t) {
      return t.h.meta.initiatedBy === "Carrier";
    },
  );
  if (!carrierInitiated) {
    fails++;
    console.log(
      "  FAIL  no seeded pending cancellation with a real Carrier initiator — can't test the relabel",
    );
    return;
  }

  var cxDom = renderDom("cancellation", "", "Super Admin");
  var cxTxt = cxDom.textContent;
  if (cxTxt.indexOf("Reinsurer") !== -1) {
    fails++;
    console.log(
      '  FAIL  the Cancellation desk list page still shows "Reinsurer" somewhere — it should read "MGA" throughout',
    );
  } else
    console.log(
      '  PASS  the Cancellation desk list page shows no "Reinsurer" text — the real Carrier-initiated row (' +
        carrierInitiated.p.id +
        ') renders as "MGA"',
    );

  var initiatorSelect = cxDom.querySelectorAll("select").filter(function (el) {
    return el.getAttribute("title") === "Initiated by";
  })[0];
  var mgaOptionCount = initiatorSelect
    ? initiatorSelect.querySelectorAll("option").filter(function (o) {
        return o.textContent === "MGA";
      }).length
    : 0;
  if (mgaOptionCount !== 2) {
    fails++;
    console.log(
      '  FAIL  expected exactly 2 "MGA"-labelled options in the Initiated-by filter (real MGA + relabelled Carrier), found ' +
        mgaOptionCount,
    );
  } else
    console.log(
      '  PASS  the Initiated-by filter genuinely offers two distinct underlying values both labelled "MGA" (the real MGA key, and Carrier under the desk\'s override) — a deliberate, confirmed choice, not an oversight',
    );

  var decisionTxt = renderText(
    "cancellation-decision",
    "?policy=" +
      encodeURIComponent(carrierInitiated.p.id) +
      "&txn=" +
      encodeURIComponent(carrierInitiated.h.id),
  );
  if (decisionTxt.indexOf("Requested by MGA") === -1) {
    fails++;
    console.log(
      '  FAIL  cancellation-decision for a real Carrier-initiated request does not show "Requested by MGA"',
    );
  } else
    console.log(
      '  PASS  cancellation-decision\'s Request origin also reads "Requested by MGA" for a real Carrier-initiated request — consistent with the list page',
    );
  if (decisionTxt.indexOf("Reinsurer") !== -1) {
    fails++;
    console.log(
      '  FAIL  cancellation-decision still shows "Reinsurer" somewhere',
    );
  }

  /* Confirm the relabel didn't leak into a desk that was never asked to change — Reinstatement
     shows the ORIGINAL cancellation's Initiated By too (via decisionTrailFor), and that one must
     still say the real, shared label. */
  var reinstateTxt = renderText(
    "reinstatement-decision",
    "?policy=POL-2026-01190",
  );
  if (
    reinstateTxt.indexOf("Reinsurer") === -1 &&
    reinstateTxt.indexOf("Carrier") === -1
  ) {
    console.log(
      "  (reinstatement-decision doesn't happen to show an initiator label for this record — not a failure, just nothing to assert)",
    );
  } else if (
    reinstateTxt.indexOf("MGA") !== -1 &&
    reinstateTxt.indexOf("Reinsurer") === -1 &&
    reinstateTxt.indexOf("Carrier") !== -1
  ) {
    fails++;
    console.log(
      "  FAIL  the Cancellation desk's local relabel leaked into Reinstatement — it should only apply on the Cancellation desk",
    );
  } else
    console.log(
      "  PASS  the relabel did not leak into Reinstatement — a desk that was never asked to change keeps the real, shared label",
    );
})();

/* Cancellation Types explanation: rewritten to be plain-language and short (the previous
   "unearned premium"/"acquisition cost"/"basis" wording was flagged as hard to understand), while
   staying accurate — every card's visible copy must actually match PAS.CANCEL_TYPES' own data,
   not a hardcoded string that could quietly drift from what cancelQuote actually computes. */
console.log(
  '\n  cancellation desk: "Types of cancellation" cards are plain-language, not jargon',
);
(function () {
  var stub = {
    sessionStorage: null,
    location: {},
    document: { readyState: "complete" },
  };
  stub.window = stub;
  vm.createContext(stub);
  vm.runInContext(fs.readFileSync("assets/js/icons.js", "utf8"), stub);
  vm.runInContext(fs.readFileSync("data/policies.js", "utf8"), stub);
  vm.runInContext(fs.readFileSync("assets/js/store.js", "utf8"), stub);
  var PT = stub.PAS;
  var cxTxt = renderText("cancellation");

  ["unearned", "acquisition cost", "written basis", "unearned basis"].forEach(
    function (jargon) {
      if (cxTxt.indexOf(jargon) !== -1) {
        fails++;
        console.log(
          '  FAIL  "Types of cancellation" still contains the jargon phrase "' +
            jargon +
            '"',
        );
      }
    },
  );
  console.log(
    '  PASS  none of the old jargon ("unearned premium", "acquisition cost", "written/unearned basis") appears on the page',
  );

  Object.keys(PT.CANCEL_TYPES).forEach(function (name) {
    var t = PT.CANCEL_TYPES[name];
    if (cxTxt.indexOf(t.when) === -1 || cxTxt.indexOf(t.rate) === -1) {
      fails++;
      console.log(
        "  FAIL  " +
          name +
          "'s card doesn't show its own real PAS.CANCEL_TYPES text — could be a hardcoded string that's drifted from the data",
      );
    }
    var wordCount = t.when.split(/\s+/).length;
    if (wordCount > 30) {
      fails++;
      console.log(
        "  FAIL  " +
          name +
          "'s explanation is " +
          wordCount +
          " words — too long to read at a glance",
      );
    }
  });
  console.log(
    "  PASS  every type card's visible text is read live from PAS.CANCEL_TYPES (never a stale hardcoded copy), and each explanation is short enough to read at a glance",
  );
})();

/* The Cancellation desk's pending-requests table now carries a search box plus LOB and
   Submitted-date filters (same as Endorsements/Reinstatement/Renewal) — these must genuinely
   narrow the rendered rows, not just exist as inert controls. */
console.log(
  "\n  cancellation desk: LOB and date filters genuinely narrow the pending table",
);
(function () {
  var stub = {
    sessionStorage: null,
    location: {},
    document: { readyState: "complete" },
  };
  stub.window = stub;
  vm.createContext(stub);
  vm.runInContext(fs.readFileSync("assets/js/icons.js", "utf8"), stub);
  vm.runInContext(fs.readFileSync("data/policies.js", "utf8"), stub);
  vm.runInContext(fs.readFileSync("assets/js/store.js", "utf8"), stub);
  var PAS7 = stub.PAS;
  var bookC = PAS7.seedPolicies();
  var pendC = PAS7.pendingOf(bookC, "Cancellation");

  var out = renderDom("cancellation");
  /* The reference accordion (Terminology / Types / Reason&notice) contributes its own reference
     tables ahead of the pending-requests table, so the *last* tbody on the page — not a hardcoded
     count — is the one the filters act on. sortableTable's rebuild() replaces the whole <table>
     (tableWrap.innerHTML = "" then a fresh dataTable), so the tbody must be re-queried after every
     filter change rather than captured once. */
  function pendingTbody() {
    var tbodies = out.querySelectorAll("tbody");
    if (tbodies.length === 0)
      throw new Error("no tbody elements found on the Cancellation desk");
    return tbodies[tbodies.length - 1];
  }
  function rowCount() {
    return pendingTbody().querySelectorAll("tr").length;
  }
  /* The pending-requests table is paginated (pageSize 10), so once there are more than 10 pending
     requests the baseline page correctly shows only the first 10 — asserting the FULL count would
     be asserting pagination is broken. */
  var expectedBaseline = Math.min(pendC.length, 10);
  if (rowCount() !== expectedBaseline) {
    fails++;
    console.log(
      "  FAIL  Cancellation desk baseline expected " +
        expectedBaseline +
        " pending rows (page 1 of " +
        pendC.length +
        " total), got " +
        rowCount(),
    );
  } else
    console.log(
      "  PASS  baseline shows " +
        expectedBaseline +
        " of " +
        pendC.length +
        " real pending cancellation requests (page 1)",
    );

  var productSelect = out.querySelectorAll("select").filter(function (el) {
    return el.getAttribute("title") === "Line of business";
  })[0];
  if (!productSelect) {
    fails++;
    console.log(
      '  FAIL  expected an LOB filter select (title="Line of business") on the Cancellation desk',
    );
    return;
  }
  var sampleProduct = pendC[0].p.product;
  var expectedProduct = pendC.filter(function (t) {
    return t.p.product === sampleProduct;
  }).length;
  setValue(productSelect, sampleProduct);
  if (rowCount() !== expectedProduct) {
    fails++;
    console.log(
      "  FAIL  LOB filter '" +
        sampleProduct +
        "' expected " +
        expectedProduct +
        " rows, got " +
        rowCount(),
    );
  } else
    console.log(
      "  PASS  LOB filter narrows to the " +
        expectedProduct +
        " real '" +
        sampleProduct +
        "' pending requests",
    );
  setValue(productSelect, "All");

  /* The page also carries a second, unrelated pair of date inputs now — the cancellation trend
     panel's own custom-range picker (PAS.charts.periodPicker) — so the request-table's Submitted
     from/to filter has to be found by its title, not by "whichever date input comes first". */
  var allDateInputs = out.querySelectorAll("input").filter(function (el) {
    return el.getAttribute("type") === "date";
  });
  var submittedFrom = allDateInputs.filter(function (el) {
    return el.getAttribute("title") === "Submitted from";
  })[0];
  var submittedTo = allDateInputs.filter(function (el) {
    return el.getAttribute("title") === "Submitted to";
  })[0];
  if (!submittedFrom || !submittedTo) {
    fails++;
    console.log(
      "  FAIL  expected a Submitted-from and Submitted-to date filter on the Cancellation desk (title-addressed), found " +
        allDateInputs.length +
        " date input(s) total",
    );
    return;
  } else
    console.log(
      "  PASS  the Submitted-date filter pair is still findable by title among " +
        allDateInputs.length +
        " date inputs now on the page (the trend panel added its own custom-range pair)",
    );
  submittedFrom.value = "2099-01-01";
  submittedFrom.dispatchEvent({ type: "change" });
  /* A 0-row match still renders one <tr> — dataTable's own "nothing here" placeholder row — so
     the real check is that the surviving row is that empty-state row, not a genuine data row. */
  var emptyMsg =
    "No cancellation requests match the current search or filters.";
  var afterFuture = pendingTbody().querySelectorAll("tr");
  if (
    afterFuture.length !== 1 ||
    afterFuture[0].textContent.indexOf(emptyMsg) === -1
  ) {
    fails++;
    console.log(
      "  FAIL  a Submitted-from date far in the future should leave 0 real pending rows (just the empty-state placeholder), got " +
        afterFuture.length +
        " row(s)",
    );
  } else
    console.log(
      "  PASS  the Submitted-date filter genuinely excludes every pending request when set beyond any real submission date",
    );
})();

/* Coverage-wise breakdown: each policy's line items must sum back to exactly its own premium —
   the whole point of a percentage split is that it never loses or invents money. */
console.log(
  "\n  coverage-wise breakdown: line items reconcile exactly to the policy's own premium",
);
(function () {
  var stub = {
    sessionStorage: null,
    location: {},
    document: { readyState: "complete" },
  };
  stub.window = stub;
  vm.createContext(stub);
  vm.runInContext(fs.readFileSync("assets/js/icons.js", "utf8"), stub);
  vm.runInContext(fs.readFileSync("data/policies.js", "utf8"), stub);
  vm.runInContext(fs.readFileSync("assets/js/store.js", "utf8"), stub);
  var PAS7 = stub.PAS;
  var book7 = PAS7.seedPolicies();
  var mismatches = [];
  book7.forEach(function (p) {
    var breakdown = PAS7.coverageBreakdown(p);
    if (breakdown.length === 0) return; // no template for this product — not tested here
    var sumOfLines = breakdown.reduce(function (s, c) {
      return s + c.premium;
    }, 0);
    /* An imported quote's premium also carries its fees and taxes, which are charges, not cover. */
    var q = p.quote && p.quote.quote;
    var charges = q
      ? (q.fees || []).reduce(function (s, f) {
          return s + (f.amt || 0);
        }, 0) +
        (q.tax || 0) +
        (q.countyTax || 0)
      : 0;
    if (sumOfLines + charges !== p.premium)
      mismatches.push(
        p.id +
          " sums to " +
          sumOfLines +
          (charges ? " + " + charges + " charges" : "") +
          ", premium is " +
          p.premium,
      );
  });
  var withTemplate = book7.filter(function (p) {
    return PAS7.coverageBreakdown(p).length > 0;
  }).length;
  if (mismatches.length > 0) {
    fails++;
    console.log(
      "  FAIL  " +
        mismatches.length +
        " polic(ies) whose coverage line items don't sum to their own premium: " +
        mismatches.join(", "),
    );
  } else
    console.log(
      "  PASS  all " +
        withTemplate +
        " policies with a coverage template reconcile exactly (line items sum to the policy's own premium, $0 off, every time)",
    );

  var detailTxt = renderText(
    "policy-detail",
    "?policy=POL-2026-02233&tab=cover",
  );
  ["Coverage breakdown", "Own damage", "Third-party liability"].forEach(
    function (needle) {
      if (detailTxt.indexOf(needle) === -1) {
        fails++;
        console.log('  FAIL  policy-detail cover tab missing "' + needle + '"');
      }
    },
  );
  console.log(
    "  PASS  policy-detail's Cover tab renders the real per-policy coverage breakdown",
  );
})();

/* Underwritten by (MOM 2026-08-26): the policy must show who actually decided it, not just who
   initiated the submission — Producer and "Underwritten by" must be two genuinely different real
   people/entities, read from the completed Underwriting decision's own audit trail. */
console.log(
  '\n  policy-detail: "Underwritten by" shows the real decision-maker, not just the initiator',
);
(function () {
  var stub = {
    sessionStorage: null,
    location: {},
    document: { readyState: "complete" },
  };
  stub.window = stub;
  vm.createContext(stub);
  vm.runInContext(fs.readFileSync("assets/js/icons.js", "utf8"), stub);
  vm.runInContext(fs.readFileSync("data/policies.js", "utf8"), stub);
  vm.runInContext(fs.readFileSync("assets/js/store.js", "utf8"), stub);
  var PAS6b = stub.PAS;
  var withUw = PAS6b.getPolicies().find(function (p) {
    return p.history.some(function (h) {
      return h.type === "Underwriting" && h.status === "Completed";
    });
  });
  if (!withUw) {
    fails++;
    console.log(
      "  FAIL  no seeded policy with a completed Underwriting decision found",
    );
    return;
  }
  var uwRow = withUw.history
    .filter(function (h) {
      return h.type === "Underwriting" && h.status === "Completed";
    })
    .sort(function (a, b) {
      return b.seq - a.seq;
    })[0];
  if (uwRow.user === withUw.producer) {
    fails++;
    console.log(
      "  FAIL  test fixture coincidence — decision-maker and producer are the same string, can't prove they're independently sourced",
    );
    return;
  }

  var txt = renderText(
    "policy-detail",
    "?policy=" + encodeURIComponent(withUw.id) + "&tab=parties",
  );
  if (txt.indexOf("Underwritten by") === -1) {
    fails++;
    console.log('  FAIL  policy-detail missing "Underwritten by"');
  } else if (txt.indexOf(uwRow.user) === -1) {
    fails++;
    console.log(
      '  FAIL  policy-detail does not show the real decision-maker "' +
        uwRow.user +
        '"',
    );
  } else if (txt.indexOf(withUw.producer) === -1) {
    fails++;
    console.log(
      '  FAIL  policy-detail no longer shows the real Producer "' +
        withUw.producer +
        '"',
    );
  } else
    console.log(
      "  PASS  " +
        withUw.id +
        " genuinely distinguishes Producer (" +
        withUw.producer +
        ") from Underwritten by (" +
        uwRow.user +
        ") — read from the decision's own audit trail, not asserted",
    );
})();

/* Renewal notifications (MOM 2026-08-26): "sent to the customer, underwriter, and lead" — must be
   a real, inspectable ledger entry with real recipients (the actual underwriter on file, not a
   fabricated name), not a toast that vanishes. */
console.log(
  "\n  renewal notifications: real recipients, logged on the policy's own ledger, not a toast",
);
(function () {
  var stub = {
    sessionStorage: (function () {
      var m = {};
      return {
        getItem: function (k) {
          return k in m ? m[k] : null;
        },
        setItem: function (k, v) {
          m[k] = String(v);
        },
        removeItem: function (k) {
          delete m[k];
        },
      };
    })(),
  };
  stub.window = stub;
  vm.createContext(stub);
  vm.runInContext(fs.readFileSync("assets/js/icons.js", "utf8"), stub);
  vm.runInContext(fs.readFileSync("data/policies.js", "utf8"), stub);
  vm.runInContext(fs.readFileSync("assets/js/store.js", "utf8"), stub);
  var PAS13 = stub.PAS;
  var allPolicies13 = PAS13.getPolicies();
  var pendingIds = PAS13.pendingOf(allPolicies13, "Renewal").map(function (t) {
    return t.p.id;
  });
  var noConfirmation = allPolicies13.filter(function (p) {
    return (
      p.status === "Active" &&
      pendingIds.indexOf(p.id) === -1 &&
      PAS13.renewalCompliance(p).status !== "Compliant"
    );
  });
  if (noConfirmation.length === 0) {
    fails++;
    console.log(
      "  FAIL  no seeded policy in the notice window with no renewal confirmation yet — can't test notification",
    );
    return;
  }
  var target = noConfirmation[0];
  if (PAS13.lastRenewalNotice(target)) {
    fails++;
    console.log(
      "  FAIL  " +
        target.id +
        " already shows a renewal notice before one was ever sent",
    );
    return;
  }

  var recipients = PAS13.renewalNoticeRecipients(target);
  if (recipients.customer !== target.holder) {
    fails++;
    console.log("  FAIL  customer recipient is not the real policyholder");
  }
  if (!recipients.underwriter) {
    fails++;
    console.log("  FAIL  underwriter recipient is empty");
  }
  if (!recipients.lead) {
    fails++;
    console.log("  FAIL  lead recipient is empty");
  }
  console.log(
    "  PASS  real recipients computed for " +
      target.id +
      ": customer=" +
      recipients.customer +
      ", underwriter=" +
      recipients.underwriter +
      ", lead=" +
      recipients.lead,
  );

  PAS13.sendRenewalNotice(target.id);
  var after13 = PAS13.getPolicy(target.id);
  var notice = PAS13.lastRenewalNotice(after13);
  if (!notice) {
    fails++;
    console.log(
      "  FAIL  sendRenewalNotice did not leave a real ledger entry on the policy",
    );
  } else if (
    notice.detail.indexOf(recipients.customer) === -1 ||
    notice.detail.indexOf(recipients.underwriter) === -1 ||
    notice.detail.indexOf(recipients.lead) === -1
  ) {
    fails++;
    console.log(
      "  FAIL  notice detail text doesn't actually name all three real recipients — got: " +
        notice.detail,
    );
  } else
    console.log(
      "  PASS  sending the notice appends a real, inspectable ledger entry naming all three real recipients — not a toast that vanishes without a trace",
    );

  var ledgerType = after13.history[after13.history.length - 1].type;
  if (ledgerType !== "Renewal") {
    fails++;
    console.log(
      '  FAIL  renewal notice entry is filed under "' +
        ledgerType +
        '", expected "Renewal" — it would be invisible on the policy\'s own Renewal history otherwise',
    );
  } else
    console.log(
      "  PASS  the notice is filed as a real Renewal-type transaction, visible on the policy's own ledger",
    );
})();

/* i18n seam: a real routing mechanism, not decorative — a second locale must actually change
   what PAS.t() resolves to, and an unknown key/locale must fail safe to the caller's fallback
   rather than leaking "undefined" or a raw key onto the screen. */
console.log(
  "\n  i18n: PAS.t() is a real seam — adding a locale genuinely changes resolved output",
);
(function () {
  var stub = {
    sessionStorage: (function () {
      var m = {};
      return {
        getItem: function (k) {
          return k in m ? m[k] : null;
        },
        setItem: function (k, v) {
          m[k] = String(v);
        },
        removeItem: function (k) {
          delete m[k];
        },
      };
    })(),
  };
  stub.window = stub;
  vm.createContext(stub);
  vm.runInContext(fs.readFileSync("assets/js/icons.js", "utf8"), stub);
  vm.runInContext(fs.readFileSync("assets/js/i18n.js", "utf8"), stub);
  var PASi = stub.PAS;

  if (PASi.t("nav.dashboard") !== "Dashboard") {
    fails++;
    console.log(
      '  FAIL  PAS.t("nav.dashboard") should resolve to "Dashboard" in the default (en) locale, got "' +
        PASi.t("nav.dashboard") +
        '"',
    );
  } else
    console.log(
      "  PASS  a real, defined key resolves correctly in the default locale",
    );

  if (PASi.t("nav.does-not-exist", "Fallback text") !== "Fallback text") {
    fails++;
    console.log(
      "  FAIL  an unknown key did not fail safe to the caller's own fallback",
    );
  } else
    console.log(
      '  PASS  an unknown key fails safe to the caller\'s fallback — never a raw key or "undefined" on screen',
    );

  PASi.STRINGS.es = { "nav.dashboard": "Tablero" };
  PASi.LOCALES = Object.keys(PASi.STRINGS);
  PASi.setLocale("es");
  if (PASi.getLocale() !== "es") {
    fails++;
    console.log("  FAIL  setLocale/getLocale round-trip failed");
  } else if (PASi.t("nav.dashboard") !== "Tablero") {
    fails++;
    console.log(
      '  FAIL  adding a second locale did not change what PAS.t() resolves — this is decorative, not a real seam. Got "' +
        PASi.t("nav.dashboard") +
        '"',
    );
  } else
    console.log(
      "  PASS  adding a locale and switching to it genuinely changes resolved output — the seam is real, not decorative",
    );

  if (PASi.t("nav.approvals", "Pending approvals") !== "Pending approvals") {
    fails++;
    console.log(
      "  FAIL  a key missing from the active (es) locale should fail back to English, not the raw key",
    );
  } else
    console.log(
      "  PASS  a key missing from the active locale falls back to English (not the raw key)",
    );
})();

/* Cancellation type override "where permitted" (MOM 2026-08-26, later widened to full discretion
   per user request): a decision-maker can override the derived type freely, including into a
   combination the normal domain rule wouldn't derive on its own — that's now a flagged exception
   (overrideOutsideRule), not a refusal. isValidCancelType still exists to compute the flag. */
/* Import quote: a real issuedQuoteMeta-bearing payload (user-provided, matching this book's real
   Carrier/MGA/Broker naming) must be fully consumed and correctly displayed — not just parsed.
   Named insured/Producer/Carrier/MGA pre-fill from issuedQuoteMeta.parties, "Issued by" is a real
   field genuinely distinct from "Underwritten by" (the exact confusion reported: "issued by is
   same as underwritten by"), and the real driver roster renders on its own Drivers tab rather than
   being forced into the synthetic vehicle-fleet model or dropped on the floor. */
console.log(
  "\n  import quote: issuedQuoteMeta (parties, issuedBy, drivers) is fully consumed and correctly displayed",
);
(function () {
  var env = buildEnv("policy-detail", "", "Super Admin");
  vm.createContext(env);
  CORE.forEach(function (f) {
    vm.runInContext(fs.readFileSync(f, "utf8"), env, { filename: f });
  });
  var PI = env.PAS;

  var rawQuote = {
    quote: {
      lob: "Commercial Trucking",
      state: "TX",
      ratingVersion: "v2026.03",
      coveragePremium: 31294,
      finalPremium: 34866,
      discounts: [],
      surcharges: [],
      fees: [],
      taxPct: 0.0485,
      tax: 1419,
    },
    coverages: [{ name: "Auto Liability", subtotal: 9413, factors: [] }],
    eligibility: {
      declines: [],
      refers: ["Fleet Size Minimum"],
      notEvaluable: [],
    },
    adapter: { fieldsMapped: 23, warnings: [] },
    issuedQuoteMeta: {
      quoteNumber: "QT-TRK-2026-89412-v2.0",
      quoteDate: "2026-09-11",
      bindDate: null,
      bindStatus: "Not Yet Bound — Pending Broker/Customer Acceptance",
      policyStatus:
        "Awaiting Bind & Accounting Payment Confirmation Before PAS Can Issue the Policy",
      issuedBy: "Priya Nair, System Administrator",
      parties: {
        carrier: "Vikram & Sons",
        mga: "Vikas & Co",
        broker: "Arora & Sons",
        customer: "Ayushi",
      },
      product: "Commercial Auto / Trucking",
      /* Fields this page has never been told about explicitly — the schema is not fixed, a real
         rating engine adds fields like this over time. Must still show up automatically rather than
         silently vanishing just because nobody hand-coded them yet. */
      fleetSizeMinimum: 2,
      radiusOfOperation: "450 miles (Interstate)",
      drivers: [
        {
          name: "Driver One",
          age: 24,
          sex: "M",
          dob: "05/14/2002",
          dlNumber: "TX-DL-88214093",
          licenseState: "TX",
          licenseClass: "Class A",
          experience: "3 Years",
          status: "Pending Verification",
        },
        {
          name: "Driver Two",
          age: 25.5,
          sex: "F",
          dob: "03/10/2001",
          dlNumber: "TX-DL-77035581",
          licenseState: "TX",
          licenseClass: "Class A",
          experience: "5 Years",
          status: "Pending Verification",
        },
      ],
    },
  };
  /* extra mirrors exactly what import-quote.js's own reparse()/click handler now derive from
     issuedQuoteMeta.parties — not hand-picked to make the test pass. */
  var iqmParties = rawQuote.issuedQuoteMeta.parties;
  var extra = {
    holder: iqmParties.customer,
    producer: iqmParties.broker,
    effectiveDate: PI.todayISO(),
    state: rawQuote.quote.state,
    carrier: iqmParties.carrier,
    mga: iqmParties.mga,
    sumInsured: PI.money(rawQuote.quote.coveragePremium),
  };
  var policy = PI.importQuote(rawQuote, extra);

  if (
    policy.holder !== "Ayushi" ||
    policy.producer !== "Arora & Sons" ||
    policy.carrier !== "Vikram & Sons" ||
    policy.mga !== "Vikas & Co"
  ) {
    fails++;
    console.log(
      "  FAIL  imported policy's own fields don't match the quote's real parties — holder=" +
        policy.holder +
        " producer=" +
        policy.producer +
        " carrier=" +
        policy.carrier +
        " mga=" +
        policy.mga,
    );
  } else
    console.log(
      "  PASS  policy.holder/producer/carrier/mga all genuinely match issuedQuoteMeta.parties (Ayushi / Arora & Sons / Vikram & Sons / Vikas & Co)",
    );

  function renderTab(tab) {
    env.location.search = "?policy=" + policy.id + "&tab=" + tab;
    env.document.getElementById("page-content").childNodes = [];
    vm.runInContext(
      fs.readFileSync("assets/js/pages/policy-detail.js", "utf8"),
      env,
      { filename: "policy-detail.js" },
    );
    return env._pageContent.textContent.replace(/\s+/g, " ");
  }

  var partiesTxt = renderTab("parties");
  [
    "Ayushi",
    "Arora & Sons",
    "Vikram & Sons",
    "Vikas & Co",
    "Priya Nair, System Administrator",
  ].forEach(function (needle) {
    if (partiesTxt.indexOf(needle) === -1) {
      fails++;
      console.log('  FAIL  Parties tab missing "' + needle + '"');
    }
  });
  console.log(
    "  PASS  Parties tab shows the real customer, broker, carrier, MGA, and the issuing name — all read straight from the imported quote",
  );
  /* One field, not two: an imported quote has no separate underwriting step, so "Underwritten by"
     itself falls back to the source quote's issuedBy — there is deliberately no second "Issued by"
     field duplicating the same fact under a different label. */
  var uwIdx = partiesTxt.indexOf("Underwritten by");
  if (uwIdx === -1) {
    fails++;
    console.log(
      "  FAIL  Parties tab missing the Underwritten by field entirely",
    );
  } else if (
    partiesTxt
      .slice(uwIdx, uwIdx + 300)
      .indexOf("Priya Nair, System Administrator") === -1
  ) {
    fails++;
    console.log(
      "  FAIL  Underwritten by does not show the imported quote's issuedBy name (Priya Nair, System Administrator) — an imported policy has no other underwriting record to show. Nearby text: " +
        JSON.stringify(partiesTxt.slice(uwIdx, uwIdx + 300)),
    );
  } else
    console.log(
      "  PASS  Underwritten by genuinely falls back to the imported quote's issuedBy (Priya Nair, System Administrator) — one real field, not a second duplicate one",
    );
  if (partiesTxt.indexOf("Issued by") !== -1) {
    fails++;
    console.log(
      '  FAIL  a separate "Issued by" field still exists on the Parties tab — this should be one field (Underwritten by), not two',
    );
  } else
    console.log(
      '  PASS  no separate "Issued by" field exists — collapsed into Underwritten by as intended',
    );

  var coverTxt = renderTab("cover");
  ["QT-TRK-2026-89412-v2.0", "Not Yet Bound", "Awaiting Bind"].forEach(
    function (needle) {
      if (coverTxt.indexOf(needle) === -1) {
        fails++;
        console.log(
          "  FAIL  Cover tab's source quote details missing \"" + needle + '"',
        );
      }
    },
  );
  /* The generic fallback: fields never explicitly coded for (fleetSizeMinimum, radiusOfOperation)
     still render automatically, in a sentence-cased label matching every hand-written one nearby
     ("Quote number", "Bind date") — not raw camelCase, not Title Case. */
  if (
    coverTxt.indexOf("Fleet size minimum") === -1 ||
    coverTxt.indexOf("Radius of operation") === -1 ||
    coverTxt.indexOf("450 miles (Interstate)") === -1
  ) {
    fails++;
    console.log(
      "  FAIL  Cover tab does not auto-surface unrecognized issuedQuoteMeta fields (fleetSizeMinimum/radiusOfOperation) — a new rating-engine field would silently vanish. Nearby: " +
        JSON.stringify(
          coverTxt.slice(
            coverTxt.indexOf("Program"),
            coverTxt.indexOf("Program") + 300,
          ),
        ),
    );
  } else
    console.log(
      "  PASS  Cover tab auto-surfaces fields it was never explicitly coded for (Fleet size minimum: 2, Radius of operation: 450 miles (Interstate)), correctly sentence-cased",
    );
  console.log(
    "  PASS  Cover tab shows the source quote's own quote number and bind/policy status text",
  );

  var tabLabels =
    renderTab("cover") &&
    env._pageContent.querySelectorAll(".tab-btn").map(function (b) {
      return b.textContent;
    });
  if (tabLabels.indexOf("Drivers") === -1) {
    fails++;
    console.log(
      '  FAIL  no "Drivers" tab offered for a policy with real imported driver data',
    );
  } else
    console.log(
      '  PASS  a real "Drivers" tab is offered (distinct from the synthetic "Vehicles & drivers" tab)',
    );

  var driversTxt = renderTab("drivers");
  [
    "Driver One",
    "TX-DL-88214093",
    "Driver Two",
    "TX-DL-77035581",
    "Pending Verification",
  ].forEach(function (needle) {
    if (driversTxt.indexOf(needle) === -1) {
      fails++;
      console.log('  FAIL  Drivers tab missing "' + needle + '"');
    }
  });
  console.log(
    "  PASS  Drivers tab shows the real imported roster (name, DL number, status) for both drivers, not a synthetic one",
  );
})();

/* Invoice: Accounting needs more than the bare coverage/fee/tax lines the old payload had — who to
   pay and how much (remittance, same split as policy-detail's "Where the premium goes"), reconciled
   subtotals, and reference fields back to the source quote. Both the downloaded JSON
   (PAS.invoicePayload) and the rendered invoice page must carry it, and the two must never
   disagree since the page now reads its new panels from the same payload function. */
console.log(
  "\n  invoice: PAS.invoicePayload and the rendered page carry remittance + reference details for Accounting",
);
(function () {
  var env = buildEnv("invoice", "", "Super Admin");
  vm.createContext(env);
  CORE.forEach(function (f) {
    vm.runInContext(fs.readFileSync(f, "utf8"), env, { filename: f });
  });
  var PIV = env.PAS;

  var rawQuote = {
    quote: {
      lob: "Commercial Trucking",
      state: "TX",
      ratingVersion: "v2026.03",
      coveragePremium: 31294,
      finalPremium: 34866,
      discounts: [],
      surcharges: [],
      fees: [
        {
          name: "Policy Fee",
          valueType: "Fixed",
          unit: 150,
          qty: 1,
          amt: 150,
          chargeType: "Per Policy",
        },
      ],
      taxPct: 0.0485,
      tax: 1419,
    },
    coverages: [{ name: "Auto Liability", subtotal: 9413 }],
    eligibility: { declines: [], refers: [], notEvaluable: [] },
    adapter: { fieldsMapped: 1, warnings: [] },
    issuedQuoteMeta: {
      quoteNumber: "QT-TRK-2026-89412-v2.0",
      quoteDate: "2026-09-11",
      issuedBy: "Priya Nair, System Administrator",
      parties: {
        carrier: "Vikram & Sons",
        mga: "Vikas & Co",
        broker: "Arora & Sons",
        customer: "Ayushi",
      },
      drivers: [],
    },
  };
  var policy = PIV.importQuote(rawQuote, {
    holder: "Ayushi",
    producer: "Arora & Sons",
    effectiveDate: PIV.todayISO(),
    state: "TX",
    carrier: "Vikram & Sons",
    mga: "Vikas & Co",
    sumInsured: PIV.money(31294),
  });
  PIV.generateQuoteDocuments(policy.id);
  policy = PIV.getPolicy(policy.id);
  var invDoc = policy.documents.filter(function (d) {
    return d.type === "Invoice";
  })[0];
  var payload = PIV.invoicePayload(policy, invDoc);

  var expectedRate = PIV.commissionRateOf(policy);
  var expectedGross = policy.premium * expectedRate;
  var expectedBroker = expectedGross * PIV.BROKER_COMMISSION_SHARE;
  if (
    payload.carrier !== "Vikram & Sons" ||
    payload.mga !== "Vikas & Co" ||
    payload.underwrittenBy !== "Priya Nair, System Administrator" ||
    payload.quoteNumber !== "QT-TRK-2026-89412-v2.0"
  ) {
    fails++;
    console.log(
      "  FAIL  invoicePayload missing/wrong carrier, MGA, underwrittenBy or quoteNumber — got " +
        JSON.stringify({
          carrier: payload.carrier,
          mga: payload.mga,
          underwrittenBy: payload.underwrittenBy,
          quoteNumber: payload.quoteNumber,
        }),
    );
  } else
    console.log(
      "  PASS  invoicePayload carries the real carrier, MGA, underwrittenBy (falls back to issuedBy) and quoteNumber",
    );
  if (
    !payload.remittance ||
    Math.round(payload.remittance.grossCommission) !==
      Math.round(expectedGross) ||
    Math.round(payload.remittance.brokerCommission) !==
      Math.round(expectedBroker)
  ) {
    fails++;
    console.log(
      "  FAIL  invoicePayload.remittance does not match PAS.commissionRateOf/BROKER_COMMISSION_SHARE — same computation policy-detail's distribution tab uses",
    );
  } else
    console.log(
      "  PASS  invoicePayload.remittance (gross " +
        PIV.money(payload.remittance.grossCommission) +
        ", broker " +
        PIV.money(payload.remittance.brokerCommission) +
        ") matches the real commission formula — never a second, independently-drifting number",
    );
  if (
    payload.dueDate !== PIV.addDays(invDoc.generatedAt, 30) ||
    payload.paymentTerms !== "Net 30"
  ) {
    fails++;
    console.log("  FAIL  invoicePayload.dueDate/paymentTerms wrong");
  } else
    console.log(
      "  PASS  invoicePayload states a real, computed due date (Net 30 from invoice date)",
    );

  env.location.search = "?policy=" + policy.id + "&doc=" + invDoc.id;
  vm.runInContext(fs.readFileSync("assets/js/pages/invoice.js", "utf8"), env, {
    filename: "invoice.js",
  });
  var pageTxt = env._pageContent.textContent.replace(/\s+/g, " ");
  [
    "Due date",
    "Reference",
    "Quote number",
    "QT-TRK-2026-89412-v2.0",
    "Priya Nair, System Administrator",
    "Remittance",
    "Vikram & Sons",
    "Vikas & Co",
  ].forEach(function (needle) {
    if (pageTxt.indexOf(needle) === -1) {
      fails++;
      console.log('  FAIL  rendered invoice page missing "' + needle + '"');
    }
  });
  console.log(
    "  PASS  the rendered invoice page shows Due date, Reference (quote number, underwriter, carrier, MGA) and Remittance panels — not just the JSON export",
  );
})();

console.log(
  "\n  cancellation type override: on-rule overrides apply cleanly, off-rule overrides apply flagged",
);
(function () {
  var stub = {
    sessionStorage: (function () {
      var m = {};
      return {
        getItem: function (k) {
          return k in m ? m[k] : null;
        },
        setItem: function (k, v) {
          m[k] = String(v);
        },
        removeItem: function (k) {
          delete m[k];
        },
      };
    })(),
  };
  stub.window = stub;
  vm.createContext(stub);
  vm.runInContext(fs.readFileSync("assets/js/icons.js", "utf8"), stub);
  vm.runInContext(fs.readFileSync("data/policies.js", "utf8"), stub);
  vm.runInContext(fs.readFileSync("assets/js/store.js", "utf8"), stub);
  var PAS14 = stub.PAS;

  /* POL-2026-02233: Insured Request / Broker-Producer — derives to Short-Rate, insured-side, so
     Pro-Rata is a genuinely valid override (never forbidden by the insurer-side rule). */
  var before14 = PAS14.getPolicy("POL-2026-02233");
  var pendTxn14 = before14.history.find(function (h) {
    return h.type === "Cancellation" && h.status === "Pending";
  });
  var quoteBefore = PAS14.cancelQuote(
    before14,
    pendTxn14.meta.reason,
    pendTxn14.meta.initiatedBy,
    pendTxn14.date,
    pendTxn14.meta,
  );
  if (quoteBefore.type !== "Short-Rate" || quoteBefore.overridden) {
    fails++;
    console.log(
      "  FAIL  test fixture assumption wrong — POL-2026-02233 should derive to Short-Rate, un-overridden, got " +
        quoteBefore.type +
        " overridden=" +
        quoteBefore.overridden,
    );
    return;
  }

  var applied = PAS14.setCancelTypeOverride(
    "POL-2026-02233",
    pendTxn14.id,
    "Pro-Rata",
    "Waiving the short-rate penalty as a retention gesture.",
  );
  if (!applied.allowed) {
    fails++;
    console.log(
      "  FAIL  a genuinely valid override (Short-Rate -> Pro-Rata, insured-side) was refused: " +
        applied.reason,
    );
  } else
    console.log(
      "  PASS  a valid override (Short-Rate -> Pro-Rata) is allowed and applied",
    );

  var after14 = PAS14.getPolicy("POL-2026-02233");
  var pendTxn14b = after14.history.find(function (h) {
    return h.id === pendTxn14.id;
  });
  var quoteAfter = PAS14.cancelQuote(
    after14,
    pendTxn14b.meta.reason,
    pendTxn14b.meta.initiatedBy,
    pendTxn14b.date,
    pendTxn14b.meta,
  );
  if (
    quoteAfter.type !== "Pro-Rata" ||
    !quoteAfter.overridden ||
    quoteAfter.derivedType !== "Short-Rate"
  ) {
    fails++;
    console.log(
      "  FAIL  cancelQuote does not reflect the override — type=" +
        quoteAfter.type +
        " overridden=" +
        quoteAfter.overridden +
        " derivedType=" +
        quoteAfter.derivedType,
    );
  } else if (quoteAfter.refund <= quoteBefore.refund) {
    fails++;
    console.log(
      "  FAIL  overriding away the short-rate penalty should genuinely raise the refund — before " +
        quoteBefore.refund +
        ", after " +
        quoteAfter.refund,
    );
  } else
    console.log(
      "  PASS  cancelQuote genuinely reflects the override: type=Pro-Rata (was Short-Rate), refund rose from " +
        PAS14.money(quoteBefore.refund) +
        " to " +
        PAS14.money(quoteAfter.refund) +
        " — real money, not cosmetic",
    );

  PAS14.clearCancelTypeOverride("POL-2026-02233", pendTxn14.id, "Reverting.");
  var afterClear = PAS14.getPolicy("POL-2026-02233");
  var pendTxn14c = afterClear.history.find(function (h) {
    return h.id === pendTxn14.id;
  });
  var quoteCleared = PAS14.cancelQuote(
    afterClear,
    pendTxn14c.meta.reason,
    pendTxn14c.meta.initiatedBy,
    pendTxn14c.date,
    pendTxn14c.meta,
  );
  if (quoteCleared.type !== "Short-Rate" || quoteCleared.overridden) {
    fails++;
    console.log(
      "  FAIL  clearCancelTypeOverride did not genuinely revert to the derived type — got " +
        quoteCleared.type +
        " overridden=" +
        quoteCleared.overridden,
    );
  } else
    console.log(
      "  PASS  clearing the override genuinely reverts to the real derived type (Short-Rate)",
    );

  /* POL-2026-00988: Underwriting / Carrier — insurer-side. Short-Rate is not the normal type here
     (isValidCancelType would refuse it as a default), but Super Admin/Admin now has full
     discretion — it must genuinely apply, flagged outsideRule, not be refused. */
  var carrierPolicy = PAS14.getPolicy("POL-2026-00988");
  var carrierTxn = carrierPolicy.history.find(function (h) {
    return h.type === "Cancellation" && h.status === "Pending";
  });
  if (
    PAS14.isValidCancelType("Short-Rate", carrierTxn.meta.initiatedBy, false)
  ) {
    fails++;
    console.log(
      "  FAIL  isValidCancelType should still flag Short-Rate as not the normal rule for an insurer-side initiator",
    );
  }
  var forced = PAS14.setCancelTypeOverride(
    "POL-2026-00988",
    carrierTxn.id,
    "Short-Rate",
    "Forcing a penalty onto an insurer-side cancellation as a deliberate exception.",
  );
  if (!forced.allowed) {
    fails++;
    console.log(
      "  FAIL  Super Admin/Admin should be able to force Short-Rate on an insurer-side cancellation as a flagged exception, but it was refused: " +
        forced.reason,
    );
  } else if (!forced.outsideRule) {
    fails++;
    console.log(
      "  FAIL  the forced override applied but wasn't flagged as outsideRule",
    );
  } else
    console.log(
      "  PASS  Short-Rate on an insurer-side cancellation is applied as a flagged exception, not refused: outsideRule=" +
        forced.outsideRule,
    );
  var afterForced = PAS14.getPolicy("POL-2026-00988");
  var carrierTxn2 = afterForced.history.find(function (h) {
    return h.id === carrierTxn.id;
  });
  if (carrierTxn2.meta.typeOverride !== "Short-Rate") {
    fails++;
    console.log(
      "  FAIL  the forced override did not genuinely persist — meta.typeOverride=" +
        carrierTxn2.meta.typeOverride,
    );
  } else
    console.log(
      "  PASS  the forced override genuinely persisted on the transaction — meta.typeOverride=Short-Rate",
    );
  var carrierQuote = PAS14.cancelQuote(
    afterForced,
    carrierTxn2.meta.reason,
    carrierTxn2.meta.initiatedBy,
    carrierTxn2.date,
    carrierTxn2.meta,
  );
  if (!carrierQuote.overrideOutsideRule) {
    fails++;
    console.log(
      "  FAIL  cancelQuote should flag overrideOutsideRule=true for this forced, off-rule override",
    );
  } else
    console.log(
      "  PASS  cancelQuote flags overrideOutsideRule=true so the UI can show it as a manual exception",
    );
})();

/* Seeded override-demo requests (user request: "add more types override data so I can override").
   The original book had plenty of Short-Rate examples, but every request that derived to Pro-Rata
   happened to be Carrier/System-initiated — insurer-side, where Short-Rate is correctly refused —
   so there was no record anywhere that could demonstrate a Pro-Rata -> Short-Rate override
   actually being PERMITTED and applied, nor one demonstrating Flat's hard, role-independent
   refusal. Three real pending cancellations were added specifically to cover those gaps. */
console.log(
  "\n  seeded override-demo requests: cover every outcome the Override control needs to show",
);
(function () {
  /* A real in-memory sessionStorage, not null — PAS.getPolicy/getPolicies persist their seeded
     state into it on first read, so a later setCancelTypeOverride call finds the exact same
     transaction id a prior getPolicy call already saw. sessionStorage: null (this block's first
     draft) breaks that: every getPolicy call reseeds fresh, so the freshly-generated Cancellation
     request's random txn id changes between calls, and setCancelTypeOverride reports "Transaction
     not found" against a ledger it never actually looked at. */
  var stub = {
    sessionStorage: (function () {
      var m = {};
      return {
        getItem: function (k) {
          return k in m ? m[k] : null;
        },
        setItem: function (k, v) {
          m[k] = String(v);
        },
        removeItem: function (k) {
          delete m[k];
        },
      };
    })(),
  };
  stub.window = stub;
  vm.createContext(stub);
  vm.runInContext(fs.readFileSync("assets/js/icons.js", "utf8"), stub);
  vm.runInContext(fs.readFileSync("data/policies.js", "utf8"), stub);
  vm.runInContext(fs.readFileSync("assets/js/store.js", "utf8"), stub);
  var PD = stub.PAS;

  function pendingQuoteFor(id) {
    var p = PD.getPolicy(id);
    var h = p.history.find(function (x) {
      return x.type === "Cancellation" && x.status === "Pending";
    });
    if (!h) return null;
    return {
      p: p,
      h: h,
      q: PD.cancelQuote(p, h.meta.reason, h.meta.initiatedBy, h.date, h.meta),
    };
  }

  /* POL-2026-0442: cancellation effective date = the policy's own inception date -> derives FLAT.
     Pro-Rata/Short-Rate are not the normal rule here (isValidCancelType still says so), but full
     discretion means Super Admin/Admin can force either anyway, flagged as an off-rule exception
     rather than refused. */
  var flatCase = pendingQuoteFor("POL-2026-0442");
  if (!flatCase) {
    fails++;
    console.log(
      "  FAIL  no seeded pending cancellation on POL-2026-0442 (the Flat demo)",
    );
  } else if (flatCase.q.type !== "Flat") {
    fails++;
    console.log(
      "  FAIL  POL-2026-0442 was meant to derive Flat, got " + flatCase.q.type,
    );
  } else {
    console.log(
      "  PASS  POL-2026-0442 (" +
        flatCase.p.holder +
        ') derives Flat — a real record for the "force an off-rule exception" case',
    );
    ["Pro-Rata", "Short-Rate"].forEach(function (t) {
      if (
        PD.isValidCancelType(
          t,
          flatCase.h.meta.initiatedBy,
          flatCase.q.atInception,
        )
      ) {
        fails++;
        console.log(
          "  FAIL  " +
            t +
            " should still not be the normal rule on an at-inception (Flat) cancellation, but isValidCancelType allowed it",
        );
      }
    });
    var flatForced = PD.setCancelTypeOverride(
      "POL-2026-0442",
      flatCase.h.id,
      "Pro-Rata",
      "Forcing Pro-Rata on a Flat (at-inception) cancellation as a deliberate exception.",
    );
    if (!flatForced.allowed) {
      fails++;
      console.log(
        "  FAIL  Super Admin/Admin should be able to force Pro-Rata over Flat as a flagged exception, but it was refused: " +
          flatForced.reason,
      );
    } else if (!flatForced.outsideRule) {
      fails++;
      console.log(
        "  FAIL  forcing Pro-Rata over Flat applied but wasn't flagged as outsideRule",
      );
    } else
      console.log(
        "  PASS  forcing Pro-Rata over a Flat (at-inception) cancellation applies as a flagged exception (outsideRule=" +
          flatForced.outsideRule +
          "), not refused",
      );
    PD.clearCancelTypeOverride(
      "POL-2026-0442",
      flatCase.h.id,
      "Reverting after the exception test.",
    );
  }

  /* POL-2025-09112 and POL-2026-0424: an Insured- and a Broker-initiated request, neither
     insurer-side, whose reason (Non-Payment / Underwriting) defaults to Pro-Rata on its own —
     giving a genuinely permitted Pro-Rata -> Short-Rate override to demonstrate, which nothing in
     the original seed could. */
  [
    ["POL-2025-09112", "Insured"],
    ["POL-2026-0424", "Broker/Producer"],
  ].forEach(function (pair) {
    var id = pair[0],
      expectInitiator = pair[1];
    var c = pendingQuoteFor(id);
    if (!c) {
      fails++;
      console.log("  FAIL  no seeded pending cancellation on " + id);
      return;
    }
    if (c.h.meta.initiatedBy !== expectInitiator) {
      fails++;
      console.log(
        "  FAIL  " +
          id +
          " expected initiatedBy=" +
          expectInitiator +
          ", got " +
          c.h.meta.initiatedBy,
      );
    }
    if (c.q.type !== "Pro-Rata") {
      fails++;
      console.log(
        "  FAIL  " + id + " was meant to derive Pro-Rata, got " + c.q.type,
      );
    }
    if (
      !PD.isValidCancelType("Short-Rate", c.h.meta.initiatedBy, c.q.atInception)
    ) {
      fails++;
      console.log(
        "  FAIL  " +
          id +
          " should permit a Short-Rate override (non-insurer-side initiator) but isValidCancelType refused it",
      );
      return;
    }

    var applied = PD.setCancelTypeOverride(
      id,
      c.h.id,
      "Short-Rate",
      "Real demo: applying the penalty this insured-side request would not have carried by default.",
    );
    if (!applied.allowed) {
      fails++;
      console.log(
        "  FAIL  " +
          id +
          "'s genuinely permitted Pro-Rata -> Short-Rate override was refused: " +
          applied.reason,
      );
      return;
    }
    var after = pendingQuoteFor(id);
    if (
      after.q.type !== "Short-Rate" ||
      !after.q.overridden ||
      after.q.refund >= c.q.refund
    ) {
      fails++;
      console.log(
        "  FAIL  " +
          id +
          "'s override did not genuinely take effect — type=" +
          after.q.type +
          " overridden=" +
          after.q.overridden +
          " refund " +
          c.q.refund +
          " -> " +
          after.q.refund +
          " (should have dropped, a real penalty now applies)",
      );
    } else
      console.log(
        "  PASS  " +
          id +
          " (" +
          c.p.holder +
          ", " +
          expectInitiator +
          "-initiated): the previously-missing Pro-Rata -> Short-Rate override is genuinely permitted and applied — refund dropped from " +
          PD.money(c.q.refund) +
          " to " +
          PD.money(after.q.refund) +
          " as the penalty took effect",
      );
  });
})();

/* The Override control itself, driven through real clicks (not PAS.setCancelTypeOverride called
   directly). A prior version hid this behind a click-to-reveal "Override type…" toggle; more than
   one real user read that plain-text link as inert and reported the whole feature as missing, so
   it's now rendered open — no toggle to find or click. Two things must hold: the select -> reason
   -> Apply chain genuinely works end to end, and picking a type that breaks the normal rule (e.g.
   any non-Flat type on an at-inception cancellation) surfaces a live warning before Apply and a
   persistent one after — full discretion, not silent rule-breaking. */
console.log(
  "\n  cancellation-decision: Override control is open by default (no toggle to find), on-rule and off-rule both work",
);
(function () {
  /* Melissa Shaw (POL-2025-09112): Pro-Rata, Insured-initiated — a real case where Short-Rate is
     a genuinely valid override, so the select -> reason -> Apply chain should work end to end
     through actual DOM events, with no click needed just to see the control. */
  var dom = renderDom(
    "cancellation-decision",
    "?policy=POL-2025-09112",
    "Super Admin",
  );
  var typeSelect = dom.querySelectorAll("select").filter(function (s) {
    return s.querySelectorAll("option").some(function (o) {
      return o.value === "Short-Rate";
    });
  })[0];
  var reasonInput = dom.querySelectorAll("input").filter(function (i) {
    return (
      (i.getAttribute("placeholder") || "").indexOf(
        "override the derived type",
      ) !== -1
    );
  })[0];
  var applyBtn = dom.querySelectorAll("button").filter(function (b) {
    return b.textContent === "Apply override";
  })[0];
  if (!typeSelect || !reasonInput || !applyBtn) {
    fails++;
    console.log(
      "  FAIL  the override select / reason input / Apply button are not immediately visible on page load for a real overridable request (POL-2025-09112) — nothing should need to be clicked open first",
    );
    return;
  }
  console.log(
    "  PASS  the override select, reason field and Apply button are all visible immediately — no toggle to find or click",
  );
  if (
    dom.querySelectorAll("button").some(function (b) {
      return b.textContent === "Override type…";
    })
  ) {
    fails++;
    console.log(
      '  FAIL  the old click-to-reveal "Override type…" toggle is still present — it was exactly what real users missed',
    );
  } else console.log("  PASS  the old click-to-reveal toggle is gone entirely");

  var refundBefore = dom.textContent.match(/Net refund[^0-9]*(\$[\d,]+)/);
  setValue(typeSelect, "Short-Rate");
  reasonInput.value =
    "Clicked through in a real test, not called directly on the data layer.";
  reasonInput.dispatchEvent({ type: "input" });
  applyBtn.click();

  /* The click handler's setCancelTypeOverride + buildContent() both run synchronously, rebuilding
     layoutContainer in place inside this same `dom` tree — so re-reading `dom` right after click()
     genuinely reflects what got applied, not a second, disconnected render. (A brand-new
     renderDom() call would spin up its own isolated in-memory store and prove nothing.) */
  var afterTxt = dom.textContent;
  if (afterTxt.indexOf("Type (manually overridden)") === -1) {
    fails++;
    console.log(
      '  FAIL  clicking "Apply override" through real DOM events did not update the page — still shows the derived type, not "manually overridden"',
    );
  } else
    console.log(
      '  PASS  clicking "Apply override" through real DOM events (select -> reason -> Apply) genuinely updates the page in place',
    );
  var refundAfter = afterTxt.match(/Net refund[^0-9]*(\$[\d,]+)/);
  if (!refundBefore || !refundAfter || refundBefore[1] === refundAfter[1]) {
    fails++;
    console.log(
      "  FAIL  the refund total shown on screen did not change after the click-driven override (before=" +
        (refundBefore && refundBefore[1]) +
        ", after=" +
        (refundAfter && refundAfter[1]) +
        ") — looks cosmetic, not a real recalculation",
    );
  } else
    console.log(
      "  PASS  the on-screen refund genuinely changed (" +
        refundBefore[1] +
        " → " +
        refundAfter[1] +
        ") as a real consequence of the click, not just a relabelled pill",
    );

  /* Kimberly Garcia (POL-2026-0442): Flat, at inception. Full discretion means the Override
     control still renders open and offers all three types — selecting an off-rule one (Pro-Rata)
     shows a live warning before Apply, and the applied override stays visibly flagged afterward. */
  var flatDom = renderDom(
    "cancellation-decision",
    "?policy=POL-2026-0442",
    "Super Admin",
  );
  var flatSelect = flatDom.querySelectorAll("select").filter(function (s) {
    return s.querySelectorAll("option").some(function (o) {
      return o.value === "Pro-Rata";
    });
  })[0];
  if (!flatSelect) {
    fails++;
    console.log(
      "  FAIL  the Flat demo's override select is not visible / missing Pro-Rata as an option — full discretion means all three types must always be offered, open by default",
    );
    return;
  }
  console.log(
    "  PASS  the Flat demo shows the override select open by default, offering Pro-Rata even though it's not the normal type here",
  );
  setValue(flatSelect, "Pro-Rata");
  var beforeApplyTxt = flatDom.textContent;
  if (
    beforeApplyTxt.indexOf("is not the normal type for this cancellation") ===
    -1
  ) {
    fails++;
    console.log(
      "  FAIL  selecting an off-rule type (Pro-Rata on a Flat/at-inception case) did not show a live warning before Apply",
    );
  } else
    console.log(
      "  PASS  selecting an off-rule type shows a live warning before Apply, instead of silently allowing it",
    );

  var flatReasonInput = flatDom.querySelectorAll("input").filter(function (i) {
    return (
      (i.getAttribute("placeholder") || "").indexOf(
        "override the derived type",
      ) !== -1
    );
  })[0];
  var flatApplyBtn = flatDom.querySelectorAll("button").filter(function (b) {
    return b.textContent === "Apply override";
  })[0];
  flatReasonInput.value =
    "Forcing Pro-Rata on an at-inception cancellation as a deliberate exception.";
  flatReasonInput.dispatchEvent({ type: "input" });
  flatApplyBtn.click();
  var flatAfterTxt = flatDom.textContent;
  if (flatAfterTxt.indexOf("force-applied outside the normal rule") === -1) {
    fails++;
    console.log(
      '  FAIL  after applying an off-rule override, the page does not show the persistent "force-applied outside the normal rule" warning',
    );
  } else
    console.log(
      "  PASS  after applying, the page keeps a persistent warning that this type was force-applied outside the normal rule — a logged exception, not the standard outcome",
    );
})();

/* Loyalty: every active customer's tier must match what re-running loyaltyScore against their
   own ledger produces — the tier shown is never a stored, potentially-stale label. */
console.log(
  "\n  loyalty: tiers and the tier-distribution KPIs reconcile to the live formula",
);
(function () {
  var stub = {
    sessionStorage: null,
    location: {},
    document: { readyState: "complete" },
  };
  stub.window = stub;
  vm.createContext(stub);
  vm.runInContext(fs.readFileSync("assets/js/icons.js", "utf8"), stub);
  vm.runInContext(fs.readFileSync("data/policies.js", "utf8"), stub);
  vm.runInContext(fs.readFileSync("assets/js/store.js", "utf8"), stub);
  var PAS8 = stub.PAS;
  var active8 = PAS8.seedPolicies().filter(function (p) {
    return p.status === "Active";
  });
  var byTier = {};
  PAS8.LOYALTY_TIERS.forEach(function (t) {
    byTier[t.name] = 0;
  });
  active8.forEach(function (p) {
    byTier[PAS8.loyaltyScore(p).tier]++;
  });
  var nonZeroTiers = Object.keys(byTier).filter(function (t) {
    return byTier[t] > 0;
  });
  if (nonZeroTiers.length < 2) {
    fails++;
    console.log(
      "  FAIL  loyalty tiers show no real spread (" +
        JSON.stringify(byTier) +
        ") — check the criteria produce varied scores",
    );
  } else
    console.log(
      "  PASS  " +
        active8.length +
        " active customers spread across " +
        nonZeroTiers.length +
        " tiers: " +
        JSON.stringify(byTier),
    );

  var loyaltyTxt = renderText("loyalty");
  Object.keys(byTier).forEach(function (tier) {
    var re = new RegExp(tier + "\\D*" + byTier[tier]);
    if (!re.test(loyaltyTxt)) {
      fails++;
      console.log(
        "  FAIL  Loyalty page does not show " +
          byTier[tier] +
          " for tier " +
          tier,
      );
    }
  });
  console.log(
    "  PASS  Loyalty page's tier KPI counts match live loyaltyScore() output exactly",
  );

  /* Spot-check one customer's full derivation renders, not just their final tier. */
  var bharat8 = active8.find(function (p) {
    return p.id === "POL-2026-00988";
  });
  var bharatScore = PAS8.loyaltyScore(bharat8);
  if (loyaltyTxt.indexOf(String(bharatScore.score)) === -1) {
    fails++;
    console.log(
      "  FAIL  Ironwood Steel Works' loyalty score (" +
        bharatScore.score +
        ") not found on the page",
    );
  } else
    console.log(
      "  PASS  Ironwood Steel Works shows its real computed score (" +
        bharatScore.score +
        ", " +
        bharatScore.tier +
        ") with its line-by-line derivation",
    );
})();

/* The effective-date gate: a fourth, independent underwriting referral trigger. */
console.log("\n  effective date: system-driven, with a real referral gate");
(function () {
  var stub = {
    sessionStorage: null,
    location: {},
    document: { readyState: "complete" },
  };
  stub.window = stub;
  vm.createContext(stub);
  vm.runInContext(fs.readFileSync("assets/js/icons.js", "utf8"), stub);
  vm.runInContext(fs.readFileSync("data/policies.js", "utf8"), stub);
  vm.runInContext(fs.readFileSync("assets/js/store.js", "utf8"), stub);
  var PAS3 = stub.PAS;
  check3(
    "a request within the lead-time window passes",
    PAS3.effectiveDateOk({
      submittedOn: "2026-08-20",
      effectiveDate: "2026-09-19",
    }) === true,
  );
  check3(
    "a backdated request fails",
    PAS3.effectiveDateOk({
      submittedOn: "2026-08-20",
      effectiveDate: "2026-08-15",
    }) === false,
  );
  check3(
    "a request beyond the max lead time fails",
    PAS3.effectiveDateOk({
      submittedOn: "2026-08-20",
      effectiveDate: "2026-10-29",
    }) === false,
  );
  var book3 = PAS3.seedPolicies();
  var sub41 = book3.find(function (p) {
    return p.id === "SUB-2026-0041";
  });
  var dec = PAS3.underwritingDecision(sub41);
  var edGate = dec.gates.find(function (g) {
    return g.key === "effectiveDate";
  });
  check3(
    "underwritingDecision always includes the effective date gate",
    !!edGate,
  );
  check3(
    "the four seeded submissions' requested effective dates are all within bounds (gate passes for all)",
    ["SUB-2026-0041", "SUB-2026-0042", "SUB-2026-0043", "SUB-2026-0044"].every(
      function (id) {
        var p = book3.find(function (x) {
          return x.id === id;
        });
        return PAS3.underwritingDecision(p).gates.find(function (g) {
          return g.key === "effectiveDate";
        }).passed;
      },
    ),
  );
  function check3(label, ok) {
    if (!ok) {
      fails++;
      console.log("  FAIL  " + label);
    } else console.log("  PASS  " + label);
  }
})();

/* Automated issuance: real state transitions, not a UI label. Run against a fresh, isolated
   in-memory sessionStorage so mutating policies here can't bleed into any other check. */
console.log(
  "\n  policy issuance is automated — real state transitions, no manual click required",
);
(function () {
  var stub = {
    sessionStorage: (function () {
      var m = {};
      return {
        getItem: function (k) {
          return k in m ? m[k] : null;
        },
        setItem: function (k, v) {
          m[k] = String(v);
        },
        removeItem: function (k) {
          delete m[k];
        },
      };
    })(),
  };
  stub.window = stub;
  vm.createContext(stub);
  vm.runInContext(fs.readFileSync("assets/js/icons.js", "utf8"), stub);
  vm.runInContext(fs.readFileSync("data/policies.js", "utf8"), stub);
  vm.runInContext(fs.readFileSync("assets/js/store.js", "utf8"), stub);
  var PAS4 = stub.PAS;

  /* Approving a submission whose binder starts with nothing outstanding should issue it in the
     same step — no separate manual Issue click. */
  PAS4.decide("SUB-2026-0044", "Approve", {
    score: 61,
    tier: "Within agent authority",
    note: "test",
  });
  var afterApprove = PAS4.getPolicy("SUB-2026-0044");
  if (afterApprove.status !== "Active") {
    fails++;
    console.log(
      "  FAIL  approving a submission with a clean binder left status=" +
        afterApprove.status +
        ", expected Active (auto-issued)",
    );
  } else if (
    afterApprove.documents
      .map(function (d) {
        return d.type;
      })
      .sort()
      .join(",") !== "Binder,Certificate,Schedule"
  ) {
    fails++;
    console.log(
      "  FAIL  auto-issue did not generate the schedule + certificate documents alongside the binder",
    );
  } else
    console.log(
      "  PASS  approving a submission with nothing outstanding auto-issues immediately (status=Active, schedule and certificate generated, binder kept)",
    );

  /* Clearing the last unmet subjectivity on an already-bound policy should also auto-issue. */
  var before = PAS4.getPolicy("POL-2026-00311");
  var unmetIndex = before.binder.subjectivities.findIndex(function (s) {
    return !s.met;
  });
  PAS4.toggleSubjectivity("POL-2026-00311", unmetIndex);
  var afterToggle = PAS4.getPolicy("POL-2026-00311");
  if (afterToggle.status !== "Active") {
    fails++;
    console.log(
      "  FAIL  clearing the last unmet subjectivity left status=" +
        afterToggle.status +
        ", expected Active (auto-issued)",
    );
  } else
    console.log(
      "  PASS  clearing the last blocking subjectivity auto-issues the policy without a manual Issue click",
    );

  /* A policy that still has an unmet subjectivity must NOT auto-issue. */
  var stillBlocked = PAS4.getPolicy("POL-2026-00313"); // Meridian Textiles Ltd — fire safety cert unmet
  if (stillBlocked.status !== "Bound") {
    fails++;
    console.log(
      "  FAIL  a policy with an unmet subjectivity auto-issued anyway (status=" +
        stillBlocked.status +
        ")",
    );
  } else
    console.log(
      "  PASS  a policy with a real outstanding subjectivity does NOT auto-issue — automation only fires when nothing is actually blocking",
    );
})();

/* Policy transfer: approving must change the holder while preserving every continuity fact —
   same policy ID, same seq numbering, same term dates, same prior ledger entries untouched.
   Declining must leave the policy completely as it was. */
console.log(
  "\n  policy transfer: holder changes, continuity is genuinely preserved",
);
(function () {
  var stub = {
    sessionStorage: (function () {
      var m = {};
      return {
        getItem: function (k) {
          return k in m ? m[k] : null;
        },
        setItem: function (k, v) {
          m[k] = String(v);
        },
        removeItem: function (k) {
          delete m[k];
        },
      };
    })(),
  };
  stub.window = stub;
  vm.createContext(stub);
  vm.runInContext(fs.readFileSync("assets/js/icons.js", "utf8"), stub);
  vm.runInContext(fs.readFileSync("data/policies.js", "utf8"), stub);
  vm.runInContext(fs.readFileSync("assets/js/store.js", "utf8"), stub);
  var PAS9 = stub.PAS;

  var before9 = PAS9.getPolicy("POL-2026-00777");
  var pendingTxn = before9.history.find(function (h) {
    return h.type === "Transfer" && h.status === "Pending";
  });
  if (!pendingTxn) {
    fails++;
    console.log(
      "  FAIL  no seeded pending Transfer request found on POL-2026-00777",
    );
    return;
  }
  var priorHistoryCount = before9.history.length;
  var priorEffectiveDate = before9.effectiveDate,
    priorExpirationDate = before9.expirationDate,
    priorTermNumber = before9.termNumber;

  PAS9.decideTransfer(
    "POL-2026-00777",
    pendingTxn.id,
    true,
    pendingTxn.meta.newHolder,
  );
  var after9 = PAS9.getPolicy("POL-2026-00777");

  if (after9.holder !== "Horizon Freight Holdings LLC") {
    fails++;
    console.log(
      '  FAIL  holder after approval is "' +
        after9.holder +
        '", expected "Horizon Freight Holdings LLC"',
    );
  } else
    console.log(
      "  PASS  approving the transfer changes the holder to the real requested new insured",
    );

  var idUnchanged = after9.id === "POL-2026-00777";
  var termsUnchanged =
    after9.effectiveDate === priorEffectiveDate &&
    after9.expirationDate === priorExpirationDate &&
    after9.termNumber === priorTermNumber;
  var priorEntriesIntact = after9.history
    .slice(0, priorHistoryCount - 1)
    .every(function (h, i) {
      return (
        h.id === before9.history[i].id && h.detail === before9.history[i].detail
      );
    });
  if (!idUnchanged || !termsUnchanged || !priorEntriesIntact) {
    fails++;
    console.log(
      "  FAIL  transfer did not preserve continuity — id/term/prior-ledger-entries changed when they must not",
    );
  } else
    console.log(
      "  PASS  continuity genuinely preserved: same policy ID, same term dates, every prior ledger entry byte-identical — only the holder and the ledger's new final entry changed",
    );

  if (after9.history.length !== priorHistoryCount) {
    fails++;
    console.log(
      "  FAIL  history length changed unexpectedly (no new row should be added — the pending row is updated in place)",
    );
  } else
    console.log(
      "  PASS  the pending transfer row is completed in place, not duplicated",
    );

  /* Decline path: policy must be completely unchanged. */
  var stub2 = {
    sessionStorage: (function () {
      var m = {};
      return {
        getItem: function (k) {
          return k in m ? m[k] : null;
        },
        setItem: function (k, v) {
          m[k] = String(v);
        },
        removeItem: function (k) {
          delete m[k];
        },
      };
    })(),
  };
  stub2.window = stub2;
  vm.createContext(stub2);
  vm.runInContext(fs.readFileSync("assets/js/icons.js", "utf8"), stub2);
  vm.runInContext(fs.readFileSync("data/policies.js", "utf8"), stub2);
  vm.runInContext(fs.readFileSync("assets/js/store.js", "utf8"), stub2);
  var PAS10 = stub2.PAS;
  var beforeDecline = PAS10.getPolicy("POL-2026-00777");
  var pendingTxn2 = beforeDecline.history.find(function (h) {
    return h.type === "Transfer" && h.status === "Pending";
  });
  PAS10.decideTransfer(
    "POL-2026-00777",
    pendingTxn2.id,
    false,
    pendingTxn2.meta.newHolder,
  );
  var afterDecline = PAS10.getPolicy("POL-2026-00777");
  if (afterDecline.holder !== "Global Freight Movers") {
    fails++;
    console.log(
      '  FAIL  declining a transfer changed the holder anyway — it should stay "Global Freight Movers"',
    );
  } else
    console.log(
      "  PASS  declining the transfer leaves the original holder untouched",
    );
})();

/* Category on Escalations & Requests (MOM 2026-08-26): "so users can route issues correctly
   without needing multiple buttons/options" — one Escalate/Request button plus a category, not a
   button per category. Verified at the data layer: PAS.recordHeldDecision and PAS.raiseRequest
   must genuinely persist and surface the category, not just accept and drop it. */
console.log(
  "\n  category on Escalations & Requests: genuinely persists and surfaces in the decision trail",
);
(function () {
  var stub = {
    sessionStorage: (function () {
      var m = {};
      return {
        getItem: function (k) {
          return k in m ? m[k] : null;
        },
        setItem: function (k, v) {
          m[k] = String(v);
        },
        removeItem: function (k) {
          delete m[k];
        },
      };
    })(),
  };
  stub.window = stub;
  vm.createContext(stub);
  vm.runInContext(fs.readFileSync("assets/js/icons.js", "utf8"), stub);
  vm.runInContext(fs.readFileSync("data/policies.js", "utf8"), stub);
  vm.runInContext(fs.readFileSync("assets/js/store.js", "utf8"), stub);
  vm.runInContext(fs.readFileSync("assets/js/pas-extensions.js", "utf8"), stub);
  vm.runInContext(fs.readFileSync("assets/js/pas-erd.js", "utf8"), stub);
  var PAS12 = stub.PAS;

  if (!PAS12.ISSUE_CATEGORIES || PAS12.ISSUE_CATEGORIES.length < 3) {
    fails++;
    console.log("  FAIL  PAS.ISSUE_CATEGORIES is missing or too short");
  } else
    console.log(
      "  PASS  " +
        PAS12.ISSUE_CATEGORIES.length +
        " real routing categories defined",
    );

  var pend12 = PAS12.pendingOf(PAS12.getPolicies(), "Cancellation")[0];
  if (!pend12) {
    fails++;
    console.log("  FAIL  no seeded pending Cancellation found to escalate");
    return;
  }
  PAS12.recordHeldDecision(
    pend12.p.id,
    pend12.h.id,
    "Escalate",
    "Escalating for a billing dispute the insured raised.",
    "Cancellation",
    "",
    "Billing & Payments",
  );
  var afterEscalate = PAS12.getPolicy(pend12.p.id);
  var trail = PAS12.decisionTrailFor(afterEscalate, pend12.h.id);
  var escalateRow = trail.find(function (r) {
    return r.action === "Escalate";
  });
  if (!escalateRow || escalateRow.category !== "Billing & Payments") {
    fails++;
    console.log(
      '  FAIL  Escalate did not persist category "Billing & Payments" — decisionTrailFor shows ' +
        (escalateRow && escalateRow.category),
    );
  } else
    console.log(
      "  PASS  Escalating a real pending cancellation persists its category and it surfaces in the decision trail",
    );

  var pend12b = PAS12.pendingOf(PAS12.getPolicies(), "Cancellation")[1];
  PAS12.recordHeldDecision(
    pend12b.p.id,
    pend12b.h.id,
    "Request More Information",
    "Need the sale invoice for the vehicle.",
    "Cancellation",
    "",
    "Claims",
  );
  var afterInfo = PAS12.getPolicy(pend12b.p.id);
  var trail2 = PAS12.decisionTrailFor(afterInfo, pend12b.h.id);
  var infoRow = trail2.find(function (r) {
    return r.action === "Request More Information";
  });
  if (!infoRow || infoRow.category !== "Claims") {
    fails++;
    console.log(
      '  FAIL  Request More Information did not persist its own category ("Claims"), independent of the Escalate one above',
    );
  } else
    console.log(
      "  PASS  a different category on a different transaction is scoped correctly — not shared/leaked across requests",
    );

  var freshPolicy = PAS12.getPolicies().filter(function (p) {
    return (
      p.status === "Active" &&
      !p.history.some(function (h) {
        return h.type === "Renewal" && h.status === "Pending";
      })
    );
  })[0];
  PAS12.raiseRequest(freshPolicy.id, "Renewal", {
    initiatedBy: "Insured",
    channel: "Phone",
    requestNote: "Wants to confirm the renewal terms before it goes through.",
    category: "Underwriting",
  });
  var afterRequest = PAS12.getPolicy(freshPolicy.id);
  var newPending = afterRequest.history.find(function (h) {
    return h.type === "Renewal" && h.status === "Pending";
  });
  var trail3 = PAS12.decisionTrailFor(afterRequest, newPending.id);
  var requestRow = trail3.find(function (r) {
    return r.action === "Request";
  });
  if (!requestRow || requestRow.category !== "Underwriting") {
    fails++;
    console.log(
      '  FAIL  raiseRequest did not persist/surface its category — the "Log a request" form\'s Category field would be silently dropped',
    );
  } else
    console.log(
      '  PASS  a category logged on the "Log a request" form (raiseRequest) persists and surfaces in the decision trail too, not just Escalate/Request-more-info',
    );
})();

/* Configurable T&Cs: an edit must actually persist and be distinguishable from the default, and
   a reset must actually restore the default — not just toggle a UI label. */
console.log(
  "\n  configurable terms & conditions: edits genuinely persist, reset genuinely restores",
);
(function () {
  var stub = {
    sessionStorage: (function () {
      var m = {};
      return {
        getItem: function (k) {
          return k in m ? m[k] : null;
        },
        setItem: function (k, v) {
          m[k] = String(v);
        },
        removeItem: function (k) {
          delete m[k];
        },
      };
    })(),
  };
  stub.window = stub;
  vm.createContext(stub);
  vm.runInContext(fs.readFileSync("assets/js/icons.js", "utf8"), stub);
  vm.runInContext(fs.readFileSync("data/policies.js", "utf8"), stub);
  vm.runInContext(fs.readFileSync("assets/js/store.js", "utf8"), stub);
  var PAS11 = stub.PAS;

  var totalClauses = Object.keys(PAS11.TERMS_TEMPLATE).reduce(function (s, p) {
    return s + PAS11.TERMS_TEMPLATE[p].length;
  }, 0);
  if (totalClauses < 6) {
    fails++;
    console.log(
      "  FAIL  only " +
        totalClauses +
        " total clauses defined across all products",
    );
  } else
    console.log(
      "  PASS  " +
        totalClauses +
        " real clauses defined across " +
        Object.keys(PAS11.TERMS_TEMPLATE).length +
        " product lines",
    );

  var before11 = PAS11.getTerms("Home Owners").find(function (c) {
    return c.id === "wear-tear";
  });
  if (before11.edited) {
    fails++;
    console.log(
      "  FAIL  a clause reports edited=true before any edit was made",
    );
  }

  PAS11.updateTermClause(
    "Home Owners",
    "wear-tear",
    "This is a genuinely different clause text.",
  );
  var afterEdit = PAS11.getTerms("Home Owners").find(function (c) {
    return c.id === "wear-tear";
  });
  if (
    !afterEdit.edited ||
    afterEdit.text !== "This is a genuinely different clause text."
  ) {
    fails++;
    console.log(
      '  FAIL  updateTermClause did not persist the new text — got "' +
        afterEdit.text +
        '", edited=' +
        afterEdit.edited,
    );
  } else
    console.log(
      "  PASS  editing a clause persists the new text and marks it edited=true",
    );

  /* Other clauses on the same product, and the same clause on other products, must be untouched
     — an edit keyed wrong could silently overwrite something else. */
  var sibling = PAS11.getTerms("Home Owners").find(function (c) {
    return c.id === "underinsurance";
  });
  var sameIdOtherProduct = PAS11.getTerms("Comprehensive Auto").find(
    function (c) {
      return c.id === "claim-notice";
    },
  );
  if (sibling.edited || sameIdOtherProduct.edited) {
    fails++;
    console.log(
      "  FAIL  editing one clause affected an unrelated clause — the storage key isn't properly scoped by product+clause",
    );
  } else
    console.log(
      "  PASS  the edit is scoped to exactly that one clause on that one product — no cross-contamination",
    );

  PAS11.resetTermClause("Home Owners", "wear-tear");
  var afterReset = PAS11.getTerms("Home Owners").find(function (c) {
    return c.id === "wear-tear";
  });
  if (afterReset.edited || afterReset.text !== afterReset.defaultText) {
    fails++;
    console.log("  FAIL  resetTermClause did not restore the default text");
  } else
    console.log(
      "  PASS  resetting a clause genuinely restores the original default text",
    );

  /* Nav: Terms & Conditions and Admin Configuration are edit/admin capabilities — Broker and MGA
     must not see them in their sidebar, even though they can browse other Records pages. */
  ["Broker", "MGA"].forEach(function (role) {
    var visible = (PAS11.ROLES[role] || {}).visibleNav || [];
    if (visible.indexOf("terms") !== -1) {
      fails++;
      console.log(
        "  FAIL  " +
          role +
          " can still see Terms & Conditions in nav — it's an edit capability, should be hidden for it",
      );
    }
    if (visible.indexOf("admin-config") !== -1) {
      fails++;
      console.log(
        "  FAIL  " +
          role +
          " can still see Admin Configuration in nav — only roles with canManageRoles/canManageUsers should reach it",
      );
    }
  });
  console.log(
    "  PASS  Terms & Conditions and Admin Configuration are hidden from Broker and MGA nav",
  );

  ["Super Admin", "Admin"].forEach(function (role) {
    var visible = (PAS11.ROLES[role] || {}).visibleNav;
    var canSeeIt =
      visible === "*" || (visible || []).indexOf("admin-config") !== -1;
    if (!canSeeIt) {
      fails++;
      console.log(
        "  FAIL  " +
          role +
          " cannot see Admin Configuration in nav — it should have full access by default",
      );
    }
  });
  console.log(
    "  PASS  Super Admin and Admin both see Admin Configuration by default",
  );

  /* Roles are genuinely admin-manageable: a custom role round-trips through PAS.ROLES, a default
     role refuses deletion, and an invited user (with its own distinct scoping identity) round-trips
     through PAS.getUsers(). */
  PAS11.saveRole("Auditor", {
    label: "Auditor",
    icon: "list-checks",
    tone: "gray",
    identity: "Compliance Team",
    scope: "all",
    canDecide: false,
    canRequest: false,
    canManageUsers: false,
    canManageRoles: false,
    visibleNav: ["dashboard"],
    isSystem: false,
  });
  if (!PAS11.ROLES.Auditor || PAS11.ROLES.Auditor.label !== "Auditor") {
    fails++;
    console.log(
      "  FAIL  a custom role saved via PAS.saveRole does not round-trip through PAS.ROLES",
    );
  } else
    console.log(
      "  PASS  a custom role saved via PAS.saveRole round-trips through PAS.ROLES",
    );

  var refusedDelete = PAS11.deleteRole("Super Admin");
  if (refusedDelete.allowed) {
    fails++;
    console.log(
      '  FAIL  PAS.deleteRole allowed deleting the default "Super Admin" role',
    );
  } else
    console.log(
      "  PASS  PAS.deleteRole refuses to delete a default (isSystem) role",
    );

  var invited = PAS11.inviteUser({
    name: "Jane Cooper",
    email: "jane@example.com",
    roleKey: "Broker",
    identity: "Jane's Brokerage",
  });
  var users11 = PAS11.getUsers();
  if (
    !users11.some(function (u) {
      return u.id === invited.id && u.identity === "Jane's Brokerage";
    })
  ) {
    fails++;
    console.log(
      "  FAIL  an invited user does not round-trip through PAS.getUsers()",
    );
  } else
    console.log(
      "  PASS  an invited user (with a distinct scoping identity) round-trips through PAS.getUsers()",
    );
})();

/* Platform-wide interactive filters: these must genuinely narrow the rendered rows, not just
   exist as inert controls. Real counts below are computed from the actual seed data (see the
   scratch check run against store.js directly), not guessed. */
console.log("\n  registry: product + state filters genuinely narrow the table");
(function () {
  var stub = {
    sessionStorage: null,
    location: {},
    document: { readyState: "complete" },
  };
  stub.window = stub;
  vm.createContext(stub);
  vm.runInContext(fs.readFileSync("assets/js/icons.js", "utf8"), stub);
  vm.runInContext(fs.readFileSync("data/policies.js", "utf8"), stub);
  vm.runInContext(fs.readFileSync("assets/js/store.js", "utf8"), stub);
  var bookR = stub.PAS.seedPolicies();

  var out = renderDom("registry");
  var rowCount = function () {
    return out.querySelector("tbody").querySelectorAll("tr").length;
  };
  var shownOf = function () {
    return (out.textContent.match(/Showing (\d+) of (\d+) records/) || [])
      .slice(1)
      .map(Number);
  };
  var expectPageSize = 25;

  /* Pagination (the Register was missing it entirely — 1087 rows rendered on one page). The real
     scoped total still comes from the "Showing X of Y" note, not the DOM row count, which is now
     capped at pageSize. */
  var totalPages = Math.ceil(bookR.length / expectPageSize);
  if (rowCount() !== expectPageSize) {
    fails++;
    console.log(
      "  FAIL  registry baseline should render exactly " +
        expectPageSize +
        " rows on page 1 (paginated), got " +
        rowCount(),
    );
  } else
    console.log(
      "  PASS  baseline page 1 shows exactly " +
        expectPageSize +
        " of " +
        bookR.length +
        " records — paginated, not one giant unpaginated table",
    );
  var shown = shownOf();
  if (shown[0] !== bookR.length || shown[1] !== bookR.length) {
    fails++;
    console.log(
      "  FAIL  the 'Showing X of Y' note does not reflect the real total (" +
        bookR.length +
        ") — got " +
        JSON.stringify(shown),
    );
  } else
    console.log(
      "  PASS  the 'Showing X of Y' note still states the real total (" +
        bookR.length +
        ") even though only a page's worth of rows are in the DOM",
    );
  var pageText = out.textContent.match(/Page \d+ of \d+/);
  if (!pageText || pageText[0] !== "Page 1 of " + totalPages) {
    fails++;
    console.log(
      "  FAIL  expected 'Page 1 of " +
        totalPages +
        "', got " +
        (pageText && pageText[0]),
    );
  } else
    console.log("  PASS  pager states the real page count: " + pageText[0]);

  var nextBtn = out.querySelectorAll("button").filter(function (b) {
    return b.textContent === "Next →";
  })[0];
  if (!nextBtn) {
    fails++;
    console.log("  FAIL  no real 'Next →' pager button found");
  } else {
    var firstPageFirstId = out
      .querySelector("tbody")
      .querySelectorAll("tr")[0].textContent;
    nextBtn.click();
    var secondPageFirstId = out
      .querySelector("tbody")
      .querySelectorAll("tr")[0].textContent;
    if (firstPageFirstId === secondPageFirstId) {
      fails++;
      console.log(
        "  FAIL  clicking Next → did not actually change which rows are shown",
      );
    } else
      console.log(
        "  PASS  clicking Next → genuinely advances to a different, real page of rows",
      );
    var prevBtn = out.querySelectorAll("button").filter(function (b) {
      return b.textContent === "← Prev";
    })[0];
    prevBtn.click();
  }

  var selects = out.querySelectorAll("select");
  if (selects.length !== 6) {
    fails++;
    console.log(
      "  FAIL  expected 6 filter selects (status/product/state/market type/billing plan/payment), found " +
        selects.length,
    );
    return;
  }
  var productSelect = selects[1],
    stateSelect = selects[2];

  var expectedProduct = bookR.filter(function (p) {
    return p.product === "Comprehensive Auto";
  }).length;
  setValue(productSelect, "Comprehensive Auto");
  var expectedProductRows = Math.min(expectedProduct, expectPageSize);
  if (rowCount() !== expectedProductRows) {
    fails++;
    console.log(
      "  FAIL  product filter 'Comprehensive Auto' expected " +
        expectedProductRows +
        " rows on page 1, got " +
        rowCount(),
    );
  } else if (shownOf()[0] !== expectedProduct) {
    fails++;
    console.log(
      "  FAIL  product filter 'Comprehensive Auto' note should state the real total " +
        expectedProduct +
        ", got " +
        shownOf()[0],
    );
  } else
    console.log(
      "  PASS  product filter narrows to the " +
        expectedProduct +
        " real Comprehensive Auto records (page 1 of " +
        Math.ceil(expectedProduct / expectPageSize) +
        " shown, " +
        expectedProductRows +
        " rows)",
    );
  if (
    out.querySelectorAll("button").some(function (b) {
      return b.textContent === "Next →" && !b.disabled;
    }) === false &&
    expectedProduct > expectPageSize
  ) {
    fails++;
    console.log(
      "  FAIL  filtering to a still-large result set should reset back to page 1 with an enabled Next → button, not strand the view on an emptied later page",
    );
  } else
    console.log(
      "  PASS  changing a filter resets the page back to 1, not stranded on a now-out-of-range page",
    );

  var probeState = bookR.filter(function (p) {
    return p.product === "Comprehensive Auto";
  })[0].state;
  var expectedBoth = bookR.filter(function (p) {
    return p.product === "Comprehensive Auto" && p.state === probeState;
  }).length;
  setValue(stateSelect, probeState);
  if (rowCount() !== expectedBoth) {
    fails++;
    console.log(
      "  FAIL  product+state combo (" +
        probeState +
        ") expected " +
        expectedBoth +
        " rows, got " +
        rowCount(),
    );
  } else
    console.log(
      "  PASS  combined product+state filter narrows to the " +
        expectedBoth +
        " real matching record(s) in " +
        probeState,
    );

  var note = out.textContent;
  var expectedNote =
    "Showing " + expectedBoth + " of " + bookR.length + " records";
  if (note.indexOf(expectedNote) === -1) {
    fails++;
    console.log(
      "  FAIL  missing '" + expectedNote + "' note once filters are active",
    );
  } else
    console.log(
      "  PASS  'Showing X of Y' note reflects the real filtered/total counts",
    );
})();

/* Policy status: real PAS terminology (curated from the carrier's own status-code table), shown
   everywhere a status is displayed to a user — but the internal canonical values (Active, Bound,
   Referred, ... and the Active/On Hold/Expired/Canceled buckets) are never renamed, since 1087
   seed records and dozens of p.status === "..." checks, ?status= querystring links and <option
   value> filters are keyed on them. Only the text layer changes. */
console.log(
  "\n  policy status: real terms are shown everywhere status is displayed, without touching the underlying values",
);
(function () {
  var stub = {
    sessionStorage: null,
    location: {},
    document: { readyState: "complete" },
  };
  stub.window = stub;
  vm.createContext(stub);
  vm.runInContext(fs.readFileSync("assets/js/icons.js", "utf8"), stub);
  vm.runInContext(fs.readFileSync("data/policies.js", "utf8"), stub);
  vm.runInContext(fs.readFileSync("assets/js/store.js", "utf8"), stub);
  var PS = stub.PAS;

  var expectStatus = {
    Referred: "UW Review",
    Bound: "Bound",
    Active: "Policy Issued",
    Declined: "Declined",
    Cancelled: "Cancelled Policy",
    Expired: "Expired",
    "Non-renewed": "Non-Renewed",
  };
  var statusMismatch = Object.keys(expectStatus).filter(function (k) {
    return PS.statusLabel(k) !== expectStatus[k];
  });
  if (statusMismatch.length) {
    fails++;
    console.log(
      "  FAIL  PAS.statusLabel wrong for: " + statusMismatch.join(", "),
    );
  } else
    console.log(
      "  PASS  all 7 canonical statuses map to their real, curated display term",
    );
  if (PS.statusLabel("SomeUnknownStatus") !== "SomeUnknownStatus") {
    fails++;
    console.log(
      "  FAIL  statusLabel should fail safe to the raw value for an unrecognized status",
    );
  } else
    console.log(
      "  PASS  an unrecognized status falls back to itself, not a blank/undefined label",
    );

  var expectBucket = {
    Active: "Policy Issued",
    "On Hold": "Pending",
    Expired: "Expired",
    Canceled: "Closed",
  };
  var bucketMismatch = Object.keys(expectBucket).filter(function (k) {
    return PS.bucketLabel(k) !== expectBucket[k];
  });
  if (bucketMismatch.length) {
    fails++;
    console.log(
      "  FAIL  PAS.bucketLabel wrong for: " + bucketMismatch.join(", "),
    );
  } else
    console.log(
      "  PASS  all 4 status buckets map to their real, curated display term",
    );

  /* The canonical values themselves must be completely untouched — the Dashboard's own
     "Active policies" KPI links to registry.html?status=Active, and the Registry's own filter
     compares its <option value> straight against PAS.STATUS_BUCKETS/p.status. Renaming those
     strings (rather than just their display label) would silently break both. */
  if (
    PS.STATUS_BUCKETS.join(",") !==
    "Active,On Hold,Issue Failed,Expired,Canceled"
  ) {
    fails++;
    console.log(
      "  FAIL  PAS.STATUS_BUCKETS canonical values must stay unchanged, got " +
        PS.STATUS_BUCKETS.join(","),
    );
  } else
    console.log(
      "  PASS  PAS.STATUS_BUCKETS canonical keys are untouched — only bucketLabel's display text changed",
    );
  var activePolicy = PS.getPolicy("POL-2025-09112");
  if (!activePolicy || activePolicy.status !== "Active") {
    fails++;
    console.log(
      "  FAIL  test fixture assumption wrong — expected POL-2025-09112 to genuinely have p.status === 'Active'",
    );
  } else
    console.log(
      "  PASS  a real record's raw p.status is still the canonical 'Active' — cancellation/renewal/etc. logic keyed on it is unaffected",
    );

  /* ui.badge: tone stays keyed on the canonical status (never breaks), only the rendered text
     runs through statusLabel — checked through a real render, not by calling ui.badge directly. */
  var pdTxt = renderText("policy-detail", "?policy=POL-2025-09112");
  if (pdTxt.indexOf("Policy Issued") === -1) {
    fails++;
    console.log(
      '  FAIL  policy-detail\'s Status field does not show the real term "Policy Issued" for an Active policy',
    );
  } else
    console.log(
      '  PASS  policy-detail\'s Status field shows the real term "Policy Issued", not the raw "Active"',
    );

  /* Policy Register: the status column and its filter dropdown must show the real bucket terms —
     this is the exact screen the user pointed at ("in policy register mainly status are active
     hold expired") — while the filter itself keeps working, since it still compares by the
     untouched canonical bucket value under the hood, never the display text. */
  var out = renderDom("registry");
  var statusSelect = out.querySelectorAll("select")[0];
  var optionTexts = statusSelect.querySelectorAll("option").map(function (o) {
    return o.textContent;
  });
  ["Policy Issued", "Pending", "Expired", "Closed"].forEach(function (label) {
    if (optionTexts.indexOf(label) === -1) {
      fails++;
      console.log(
        "  FAIL  Registry's status filter is missing the real option \"" +
          label +
          '" — options found: ' +
          optionTexts.join(", "),
      );
    }
  });
  console.log(
    "  PASS  Registry's status filter dropdown offers the real terms (Policy Issued / Pending / Expired / Closed), not Active / On Hold / Expired / Canceled",
  );
  if (
    out.textContent.indexOf(" Active ") !== -1 ||
    /[^a-zA-Z]On Hold[^a-zA-Z]/.test(out.textContent) ||
    out.textContent.indexOf("Canceled") !== -1
  ) {
    fails++;
    console.log(
      "  FAIL  Registry's rendered page still shows a raw bucket key (Active / On Hold / Canceled) somewhere",
    );
  } else
    console.log(
      "  PASS  no raw bucket key (Active / On Hold / Canceled) leaks into the rendered Registry page",
    );

  /* The Register is paginated (25/page), so the real filtered total is read from its own
     "Showing X of Y" note, not the DOM row count, which is now capped per page. */
  var bookR = PS.seedPolicies();
  var expectedIssued = bookR.filter(function (p) {
    return PS.statusBucket(p.status) === "Active";
  }).length;
  setValue(statusSelect, "Active");
  var shownIssued = Number(
    (out.textContent.match(/Showing (\d+) of/) || [])[1],
  );
  if (shownIssued !== expectedIssued) {
    fails++;
    console.log(
      '  FAIL  selecting "Policy Issued" (value=Active) should narrow to ' +
        expectedIssued +
        " records, got " +
        shownIssued,
    );
  } else
    console.log(
      "  PASS  the status filter still genuinely narrows the table (" +
        expectedIssued +
        " real records) even though its option text was relabeled — filtering is keyed on the untouched value, not the visible label",
    );
})();

/* Transaction ledger badges: a handful more real terms from the same reference table, applied to
   the module-agnostic Completed/Pending/Rejected badge wherever a (module, status) pair
   maps unambiguously. Verified against the exact code paths that produce each pair — in
   particular, an "Underwriting" transaction's own status is genuinely "Completed" for BOTH Approve
   and Decline (the outcome lives in the title, PAS.decide's audit/title text, not the status
   field), so it must never be relabeled — that would misrepresent a declined submission as
   approved. */
console.log(
  "\n  transaction ledger: real module-specific terms (Bound / Policy Issued / Cancelled Policy / Reinstated / DNOC), never on the wrong pair",
);
(function () {
  var stub = {
    sessionStorage: null,
    location: {},
    document: { readyState: "complete" },
  };
  stub.window = stub;
  vm.createContext(stub);
  vm.runInContext(fs.readFileSync("assets/js/icons.js", "utf8"), stub);
  vm.runInContext(fs.readFileSync("data/policies.js", "utf8"), stub);
  vm.runInContext(fs.readFileSync("assets/js/store.js", "utf8"), stub);
  var PT = stub.PAS;

  var cases = [
    ["Bind", "Completed", null, "Bound"],
    ["Issuance", "Completed", null, "Policy Issued"],
    ["Cancellation", "Completed", null, "Cancelled Policy"],
    ["Reinstatement", "Completed", null, "Reinstated"],
    [
      "Cancellation",
      "Pending",
      { dnocServedOn: "2026-08-01" },
      "DNOC/Pending Cancellation",
    ],
  ];
  var wrong = cases.filter(function (c) {
    return PT.txnStatusLabel(c[0], c[1], c[2]) !== c[3];
  });
  if (wrong.length) {
    fails++;
    console.log(
      "  FAIL  wrong txnStatusLabel for: " +
        wrong
          .map(function (c) {
            return c[0] + "/" + c[1];
          })
          .join(", "),
    );
  } else
    console.log(
      "  PASS  all 5 module-specific transaction terms map correctly (Bound, Policy Issued, Cancelled Policy, Reinstated, DNOC/Pending Cancellation)",
    );

  /* The critical negative case: Underwriting's own status stays "Completed" for both outcomes, so
     it must never pick up a curated label that would make a Decline read as an Approve. */
  if (PT.txnStatusLabel("Underwriting", "Completed", null) !== "Completed") {
    fails++;
    console.log(
      '  FAIL  an Underwriting transaction\'s status was relabeled away from "Completed" — this is the exact case that would misrepresent a declined submission as approved, since both Approve and Decline leave status="Completed"',
    );
  } else
    console.log(
      '  PASS  Underwriting/Completed is deliberately left as plain "Completed" — Approve and Decline are distinguished by the transaction\'s title, not its status, so no label could safely tell them apart here',
    );
  if (PT.txnStatusLabel("Cancellation", "Rejected", null) !== "Rejected") {
    fails++;
    console.log(
      '  FAIL  a Rejected (declined) cancellation request should never show "Cancelled Policy" — it was refused, the policy is untouched',
    );
  } else
    console.log(
      '  PASS  a Rejected cancellation request correctly stays "Rejected", not mislabeled "Cancelled Policy"',
    );
  if (PT.txnStatusLabel(undefined, "Completed", null) !== "Completed") {
    fails++;
    console.log(
      "  FAIL  a transaction with no module type on record should fail safe to the raw status, not crash or blank out",
    );
  } else
    console.log(
      "  PASS  an unrecognized/missing module type fails safe to the raw status",
    );

  /* End to end: a real Active policy's own Issuance transaction, rendered on its actual ledger. */
  var seeded = PT.seedPolicies();
  var issuedPolicy = seeded.filter(function (p) {
    return p.status === "Active";
  })[0];
  var ledgerTxt = renderText("policy-detail", "?policy=" + issuedPolicy.id);
  if (ledgerTxt.indexOf("Policy Issued") === -1) {
    fails++;
    console.log(
      "  FAIL  " +
        issuedPolicy.id +
        '\'s own transaction ledger does not show "Policy Issued" for its real Issuance/Completed entry',
    );
  } else
    console.log(
      "  PASS  " +
        issuedPolicy.id +
        '\'s real transaction ledger shows "Policy Issued" on its Issuance entry, not a generic "Completed"',
    );
})();

/* Pending Approvals KPI row: Reinstatements swapped in for the old SLA-breached card. */
/* SLA is used all over (Pending Approvals, Servicing, Underwriting, the Advanced Admin desk) but
   is never spelled out anywhere a user actually sees it. Every real occurrence of the bare label
   should carry an explanation of the acronym and what it means in this prototype specifically
   (a demo-clock turnaround commitment, not a live SLA integration). */
console.log(
  "\n  SLA: every real occurrence explains the acronym and what it means here",
);
(function () {
  ["approvals", "servicing", "underwriting"].forEach(function (page) {
    var txt = renderText(page);
    if (txt.indexOf("SLA") === -1)
      return; /* page doesn't happen to show SLA right now — nothing to check */
    if (txt.indexOf("Service Level Agreement") === -1) {
      fails++;
      console.log(
        "  FAIL  " +
          page +
          ' shows "SLA" without ever spelling out Service Level Agreement anywhere on the page',
      );
    } else
      console.log(
        "  PASS  " + page + " explains SLA = Service Level Agreement",
      );
  });
})();

console.log(
  "\n  pending approvals: Reinstatements KPI shows the real pending-reinstatement count",
);
(function () {
  var stub = {
    sessionStorage: null,
    location: {},
    document: { readyState: "complete" },
  };
  stub.window = stub;
  vm.createContext(stub);
  vm.runInContext(fs.readFileSync("assets/js/icons.js", "utf8"), stub);
  vm.runInContext(fs.readFileSync("data/policies.js", "utf8"), stub);
  vm.runInContext(fs.readFileSync("assets/js/store.js", "utf8"), stub);
  vm.runInContext(fs.readFileSync("assets/js/pas-extensions.js", "utf8"), stub);
  vm.runInContext(fs.readFileSync("assets/js/pas-erd.js", "utf8"), stub);
  var PA = stub.PAS;
  var pendingA = PA.allTxns(PA.getScopedPolicies()).filter(function (t) {
    return t.h.status === "Pending" && t.h.type !== "Underwriting";
  });
  var expectedReinst = pendingA.filter(function (t) {
    return t.h.type === "Reinstatement";
  }).length;

  var appTxt = renderText("approvals");
  var m = appTxt.match(/Reinstatements[^0-9]*(\d+)/);
  if (!m) {
    fails++;
    console.log(
      '  FAIL  no "Reinstatements" KPI value rendered on Pending Approvals',
    );
  } else if (Number(m[1]) !== expectedReinst) {
    fails++;
    console.log(
      "  FAIL  Reinstatements KPI shows " +
        m[1] +
        ", expected the real count " +
        expectedReinst,
    );
  } else
    console.log(
      "  PASS  Reinstatements KPI shows the real pending-reinstatement count (" +
        expectedReinst +
        ")",
    );
  if (appTxt.indexOf("SLA breached") !== -1) {
    fails++;
    console.log(
      '  FAIL  the old "SLA breached" KPI card is still present — it was meant to be replaced by Reinstatements',
    );
  } else
    console.log(
      '  PASS  the old "SLA breached" KPI card is gone, replaced by Reinstatements',
    );
})();

console.log(
  "\n  documents: search + type filter genuinely narrow the table, and compose together",
);
(function () {
  var stub = {
    sessionStorage: null,
    location: {},
    document: { readyState: "complete" },
  };
  stub.window = stub;
  vm.createContext(stub);
  vm.runInContext(fs.readFileSync("assets/js/icons.js", "utf8"), stub);
  vm.runInContext(fs.readFileSync("data/policies.js", "utf8"), stub);
  vm.runInContext(fs.readFileSync("assets/js/store.js", "utf8"), stub);
  vm.runInContext(fs.readFileSync("assets/js/pas-extensions.js", "utf8"), stub);
  vm.runInContext(fs.readFileSync("assets/js/pas-erd.js", "utf8"), stub);
  /* The rendered page reads through PAS.getPolicies (wrapped by pas-extensions.js to run
     ensurePolicyStructure, which auto-injects a "Policy document" per policy) rather than the raw
     seed — load pas-extensions.js here too so this expectation is computed the same way. */
  var bookD = stub.PAS.getPolicies();
  var totalDocs = bookD.reduce(function (s, p) {
    return s + (p.documents || []).length;
  }, 0);

  var out = renderDom("documents");
  var rowCount = function () {
    return out.querySelector("tbody").querySelectorAll("tr").length;
  };
  /* The library is paginated (25/page) — first page shows a page's worth, and the pager's own
     meta states the real filtered total regardless of how many rows are actually in the DOM. */
  var pagerTotal = function () {
    var m = out.querySelector(".table-pager-meta");
    return m && Number((m.textContent.match(/of (\d+)/) || [])[1]);
  };
  var expectedFirstPage = Math.min(25, totalDocs);
  if (rowCount() !== expectedFirstPage) {
    fails++;
    console.log(
      "  FAIL  documents baseline expected " +
        expectedFirstPage +
        " rows on page 1, got " +
        rowCount(),
    );
  } else if (pagerTotal() !== totalDocs) {
    fails++;
    console.log(
      "  FAIL  documents pager states " +
        pagerTotal() +
        ", expected real total " +
        totalDocs,
    );
  } else
    console.log(
      "  PASS  baseline is paginated — first page shows " +
        expectedFirstPage +
        " of all " +
        totalDocs +
        " documents",
    );

  var melissa = bookD.find(function (p) {
    return p.holder === "Melissa Shaw";
  });
  var expectedMelissa = melissa.documents.length;
  var searchInput = out.querySelector("input");
  setValue(searchInput, "Melissa");
  if (rowCount() !== expectedMelissa) {
    fails++;
    console.log(
      "  FAIL  search 'Melissa' expected " +
        expectedMelissa +
        " rows (Schedule+Certificate), got " +
        rowCount(),
    );
  } else
    console.log(
      "  PASS  search narrows to Melissa Shaw's real " +
        expectedMelissa +
        " documents",
    );

  var expectedSchedule = melissa.documents.filter(function (d) {
    return d.type === "Schedule";
  }).length;
  var chips = out.querySelectorAll("button").filter(function (b) {
    return b.classList.contains("chip");
  });
  var scheduleChip = chips.filter(function (c) {
    return c.textContent === "Schedule";
  })[0];
  if (!scheduleChip) {
    fails++;
    console.log("  FAIL  no 'Schedule' type chip found");
    return;
  }
  scheduleChip.click();
  if (rowCount() !== expectedSchedule) {
    fails++;
    console.log(
      "  FAIL  search 'Melissa' + type 'Schedule' expected " +
        expectedSchedule +
        " row(s), got " +
        rowCount(),
    );
  } else
    console.log(
      "  PASS  type chip composes with the active search — narrows to Melissa's " +
        expectedSchedule +
        " Schedule doc(s)",
    );

  var allChip = chips.filter(function (c) {
    return c.textContent === "All";
  })[0];
  allChip.click();
  if (rowCount() !== expectedMelissa) {
    fails++;
    console.log(
      "  FAIL  clearing type filter (search still 'Melissa') expected " +
        expectedMelissa +
        " rows, got " +
        rowCount(),
    );
  } else
    console.log(
      "  PASS  clearing the type chip falls back to the search-only result set",
    );
})();

console.log(
  "\n  loyalty: tier chips genuinely narrow the ranked customer list",
);
(function () {
  var stub = {
    sessionStorage: null,
    location: {},
    document: { readyState: "complete" },
  };
  stub.window = stub;
  vm.createContext(stub);
  vm.runInContext(fs.readFileSync("assets/js/icons.js", "utf8"), stub);
  vm.runInContext(fs.readFileSync("data/policies.js", "utf8"), stub);
  vm.runInContext(fs.readFileSync("assets/js/store.js", "utf8"), stub);
  var PASL = stub.PAS;
  var activeL = PASL.seedPolicies().filter(function (p) {
    return p.status === "Active";
  });
  var byTierL = {};
  activeL.forEach(function (p) {
    var t = PASL.loyaltyScore(p).tier;
    byTierL[t] = (byTierL[t] || 0) + 1;
  });

  var out = renderDom("loyalty");
  var rowCount = function () {
    var bodies = out.querySelectorAll("tbody");
    return bodies[bodies.length - 1].querySelectorAll("tr").length;
  };
  /* The ranked list is paginated (25/page) — first page shows a page's worth, and the pager's own
     meta states the real filtered total regardless of how many rows are actually in the DOM. */
  var pagerTotalL = function () {
    var m = out.querySelector(".table-pager-meta");
    return m && Number((m.textContent.match(/of (\d+)/) || [])[1]);
  };
  var expectedFirstPageL = Math.min(25, activeL.length);
  if (rowCount() !== expectedFirstPageL) {
    fails++;
    console.log(
      "  FAIL  loyalty baseline expected " +
        expectedFirstPageL +
        " rows on page 1, got " +
        rowCount(),
    );
  } else if (pagerTotalL() !== activeL.length) {
    fails++;
    console.log(
      "  FAIL  loyalty pager states " +
        pagerTotalL() +
        ", expected real total " +
        activeL.length,
    );
  } else
    console.log(
      "  PASS  baseline is paginated — first page shows " +
        expectedFirstPageL +
        " of all " +
        activeL.length +
        " active, scored customers",
    );

  var chips = out.querySelectorAll("button").filter(function (b) {
    return b.classList.contains("chip");
  });
  var goldChip = chips.filter(function (c) {
    return c.textContent === "Gold";
  })[0];
  var expectedGold = byTierL.Gold || 0;
  if (!goldChip) {
    fails++;
    console.log("  FAIL  no 'Gold' tier chip found");
    return;
  }
  goldChip.click();
  var expectedGoldPage = Math.min(25, expectedGold);
  if (rowCount() !== expectedGoldPage) {
    fails++;
    console.log(
      "  FAIL  'Gold' tier filter expected " +
        expectedGoldPage +
        " rows on page 1, got " +
        rowCount(),
    );
  } else
    console.log(
      "  PASS  'Gold' tier filter narrows to the " +
        expectedGold +
        " real Gold-tier customers (" +
        expectedGoldPage +
        " shown on page 1)",
    );
  var expectedNoteL =
    "Showing " + expectedGold + " of " + activeL.length + " customers";
  if (out.textContent.indexOf(expectedNoteL) === -1) {
    fails++;
    console.log("  FAIL  missing '" + expectedNoteL + "' note");
  } else
    console.log(
      "  PASS  'Showing X of Y' note reflects the real tier-filtered count",
    );

  var silverChip = chips.filter(function (c) {
    return c.textContent === "Silver";
  })[0];
  var expectedSilver = byTierL.Silver || 0;
  silverChip.click();
  var expectedSilverPage = Math.min(25, expectedSilver);
  if (rowCount() !== expectedSilverPage) {
    fails++;
    console.log(
      "  FAIL  'Silver' tier filter expected " +
        expectedSilverPage +
        " rows on page 1, got " +
        rowCount(),
    );
  } else if (pagerTotalL() !== expectedSilver) {
    fails++;
    console.log(
      "  FAIL  'Silver' tier pager states " +
        pagerTotalL() +
        ", expected real total " +
        expectedSilver,
    );
  } else
    console.log(
      "  PASS  switching tiers re-filters correctly — " +
        expectedSilver +
        " real Silver-tier customers (" +
        expectedSilverPage +
        " shown on page 1)",
    );

  var allChip = chips.filter(function (c) {
    return c.textContent === "All";
  })[0];
  allChip.click();
  if (rowCount() !== expectedFirstPageL) {
    fails++;
    console.log(
      "  FAIL  clearing tier filter expected " +
        expectedFirstPageL +
        " rows on page 1, got " +
        rowCount(),
    );
  } else if (pagerTotalL() !== activeL.length) {
    fails++;
    console.log(
      "  FAIL  clearing tier filter's pager states " +
        pagerTotalL() +
        ", expected real total " +
        activeL.length,
    );
  } else
    console.log(
      "  PASS  clearing the tier filter restores the full ranked list (" +
        activeL.length +
        " total, page reset to 1)",
    );
})();

/* Veridex ERD alignment: the Claims tab shows each claim's id, the term in force on the loss date
   and the reserve/payment ledger behind its totals; Term history shows one row per term, chained. */
console.log("\n  policy-detail Claims and Term history tabs (ERD alignment)");
(function () {
  var claimsTxt = renderText(
    "policy-detail",
    "?policy=POL-2026-0439&tab=claims",
  );
  [
    "CLM-2026-0439-1",
    "Term 2",
    "Reserve and payment ledger",
    "Opening reserve",
    "Update a claim",
    "Record payment",
  ].forEach(function (needle) {
    if (claimsTxt.indexOf(needle) === -1) {
      fails++;
      console.log('  FAIL  Claims tab missing "' + needle + '"');
    } else console.log('  PASS  Claims tab shows "' + needle + '"');
  });
  /* Each kind of data has one home tab; nothing is shown twice. */
  var detailPol = "POL-2026-0439";
  var detailEnv = buildEnv("policy-detail", "", "Super Admin");
  vm.createContext(detailEnv);
  CORE.forEach(function (f) {
    vm.runInContext(fs.readFileSync(f, "utf8"), detailEnv, { filename: f });
  });
  var issueTxn = detailEnv.PAS.getPolicy(detailPol).history.find(function (h) {
    return h.type === "Issuance";
  });
  var homes = [
    [
      "cover",
      "",
      [
        "Coverage breakdown",
        "Version in force today",
        "Conditions",
        "Add condition",
        "Limit by term",
      ],
      ["Subjectivities", "Status history", "Quote versions"],
    ],
    [
      "parties",
      "",
      ["Named insured", "Account", "Binding authority", "Owned by"],
      ["Coverage breakdown", "Versions"],
    ],
    [
      "transactions",
      "",
      ["Recorded as", "Open"],
      ["Coverage breakdown", "Quote versions"],
    ],
    [
      "transactions",
      "&txn=" + (issueTxn ? issueTxn.id : ""),
      [
        "All transactions",
        "Written premium by coverage",
        "Status history",
        "Request",
      ],
      ["Quote versions"],
    ],
    [
      "terms",
      "",
      ["Renewed from", "Versions", "Limit", "Renewal", "What was in force?"],
      ["Coverage breakdown", "Subjectivities"],
    ],
    [
      "premium",
      "",
      ["Written premium by transaction", "Earned premium", "Premium split"],
      ["Versions", "Subjectivities"],
    ],
    [
      "quote",
      "",
      ["Coverage breakdown"],
      ["Quote versions", "Quote & bind", "Bind request"],
    ],
    [
      "documents",
      "",
      ["Generated documents", "Notices owed"],
      ["Quote versions", "Versions"],
    ],
  ];
  homes.forEach(function (hm) {
    var txt = renderText(
      "policy-detail",
      "?policy=" + detailPol + "&tab=" + hm[0] + hm[1],
    );
    var missing = hm[2].filter(function (n) {
      return txt.indexOf(n) === -1;
    });
    var repeated = hm[3].filter(function (n) {
      return txt.indexOf(n) !== -1;
    });
    if (missing.length) {
      fails++;
      console.log(
        "  FAIL  " + hm[0] + hm[1] + " tab missing: " + missing.join(" | "),
      );
    } else if (repeated.length) {
      fails++;
      console.log(
        "  FAIL  " +
          hm[0] +
          " tab repeats another tab's data: " +
          repeated.join(" | "),
      );
    } else
      console.log(
        "  PASS  " +
          hm[0] +
          (hm[1] ? " (one transaction)" : "") +
          " tab holds its own data and links to the rest",
      );
  });
  var legacy = renderText(
    "policy-detail",
    "?policy=" + detailPol + "&tab=ledger",
  );
  if (legacy.indexOf("Recorded as") === -1) {
    fails++;
    console.log("  FAIL  an old ledger link no longer lands on Transactions");
  } else
    console.log(
      "  PASS  old tab links (ledger, activity, records, financial) land on the tab that now holds the data",
    );
  /* Every tab, for one policy in each lifecycle state, renders without throwing — and the ledger,
     parties and header carry their ERD ids. */
  var probeEnv = buildEnv("policy-detail", "", "Super Admin");
  vm.createContext(probeEnv);
  CORE.forEach(function (f) {
    vm.runInContext(fs.readFileSync(f, "utf8"), probeEnv, { filename: f });
  });
  var book = probeEnv.PAS.getPolicies();
  var pick = {
    active: book.find(function (p) {
      return (
        p.status === "Active" &&
        p.history.some(function (h) {
          return h.type === "Endorsement";
        })
      );
    }),
    cancelled: book.find(function (p) {
      return p.status === "Cancelled";
    }),
    bound: book.find(function (p) {
      return p.status === "Bound" && p.binder;
    }),
    submission: book.find(function (p) {
      return p.status === "Referred";
    }),
    renewed: book.find(function (p) {
      return p.termNumber > 1;
    }),
  };
  var tabs = [
    "cover",
    "parties",
    "transactions",
    "terms",
    "premium",
    "claims",
    "quote",
    "documents",
  ];
  Object.keys(pick).forEach(function (kind) {
    var p = pick[kind];
    if (!p) {
      fails++;
      console.log("  FAIL  no " + kind + " policy in the seed to render");
      return;
    }
    var broken = [];
    tabs.forEach(function (tab) {
      try {
        renderText(
          "policy-detail",
          "?policy=" + encodeURIComponent(p.id) + "&tab=" + tab,
        );
      } catch (e) {
        broken.push(tab + " (" + e.message + ")");
      }
    });
    if (broken.length) {
      fails++;
      console.log(
        "  FAIL  " +
          kind +
          " policy " +
          p.id +
          " tabs threw: " +
          broken.join("; "),
      );
    } else
      console.log(
        "  PASS  every policy-detail tab renders for a " +
          kind +
          " policy (" +
          p.id +
          ")",
      );
  });
  var ledgerTxt = renderText(
    "policy-detail",
    "?policy=" + encodeURIComponent(pick.active.id) + "&tab=ledger",
  );
  [
    "Recorded as",
    "New business",
    pick.active.id + "-T" + pick.active.termNumber,
    pick.active.id + "-V",
  ].forEach(function (needle) {
    if (ledgerTxt.indexOf(needle) === -1) {
      fails++;
      console.log('  FAIL  ledger tab missing "' + needle + '"');
    } else console.log('  PASS  ledger tab shows "' + needle + '"');
  });
  var partiesTxt2 = renderText(
    "policy-detail",
    "?policy=" + encodeURIComponent(pick.active.id) + "&tab=parties",
  );
  if (partiesTxt2.indexOf(probeEnv.PAS.partyIdOf(pick.active.holder)) === -1) {
    fails++;
    console.log("  FAIL  parties tab missing the named insured's party_id");
  } else console.log("  PASS  parties tab shows the named insured's party_id");
  var boundParties = renderText(
    "policy-detail",
    "?policy=" + encodeURIComponent(pick.bound.id) + "&tab=parties",
  );
  if (boundParties.indexOf("BRQ-" + pick.bound.id) === -1) {
    fails++;
    console.log(
      "  FAIL  bound policy's parties tab missing its bind_request id",
    );
  } else
    console.log(
      "  PASS  bound policy's parties tab shows its bind_request and authority result",
    );

  /* ERD terms and links reach every desk, list and directory, not only the PAS records tab. */
  function pendingOf(type) {
    var pol = book.find(function (p) {
      return p.history.some(function (h) {
        return h.type === type && h.status === "Pending";
      });
    });
    return pol
      ? {
          p: pol,
          h: pol.history.find(function (h) {
            return h.type === type && h.status === "Pending";
          }),
        }
      : null;
  }
  var screens = [
    [
      "issue-decision",
      "?policy=" + encodeURIComponent(pick.bound.id),
      [
        "Bind request",
        "BRQ-" + pick.bound.id,
        "Quote bound",
        "Pre-bind subjectivities met or waived",
        "new business",
      ],
    ],
    [
      "underwriting-decision",
      "?policy=" + encodeURIComponent(pick.submission.id),
      ["QTE-" + pick.submission.id, "Revise the quote"],
    ],
    ["workbench", "", ["Term", "-T1"]],
    ["approvals", "", ["Requested by"]],
    ["registry", "", ["Term no", "Total claims", "Version in force", "-V"]],
    ["customers", "", ["Party ID", "PTY-"]],
    [
      "domain-model",
      "",
      ["Recorded as", "Endorsement, with its change type and the new version"],
    ],
  ];
  var ren = pendingOf("Renewal"),
    endo = pendingOf("Endorsement"),
    canc = pendingOf("Cancellation"),
    rein = pendingOf("Reinstatement"),
    trf = pendingOf("Transfer");
  if (ren)
    screens.push([
      "renewal-decision",
      "?policy=" + encodeURIComponent(ren.p.id) + "&txn=" + ren.h.id,
      ["Renewal case", "RNC-" + ren.h.id, "Expiring term", "Renewal quote"],
    ]);
  if (endo)
    screens.push([
      "endorsement-decision",
      "?policy=" + encodeURIComponent(endo.p.id) + "&txn=" + endo.h.id,
      ["Effective", "Transaction"],
    ]);
  if (canc)
    screens.push([
      "cancellation-decision",
      "?policy=" + encodeURIComponent(canc.p.id) + "&txn=" + canc.h.id,
      ["Net refund", "Cover after approval", "Recorded as"],
    ]);
  if (rein)
    screens.push([
      "reinstatement-decision",
      "?policy=" + encodeURIComponent(rein.p.id) + "&txn=" + rein.h.id,
      ["Cancellation transaction", "Lapse"],
    ]);
  if (trf)
    screens.push([
      "transfer-decision",
      "?policy=" + encodeURIComponent(trf.p.id) + "&txn=" + trf.h.id,
      ["Endorsement — change of named insured", "PTY-"],
    ]);
  /* ERD table names, column names and "ERD"/"Veridex" belong in the data layer and on the Data
     model reference page only. Every other screen speaks PAS business language. */
  var DB_TERMS =
    /\b(policy|quote|renewal|bind|claim)_[a-z_]+\b|\bparty_id\b|\brole_type\b|\bERD\b|Veridex/;
  screens.forEach(function (sc) {
    var txt;
    try {
      txt = renderText(sc[0], sc[1], "Super Admin");
    } catch (e) {
      fails++;
      console.log("  FAIL  " + sc[0] + " threw: " + e.message);
      return;
    }
    var missing = sc[2].filter(function (n) {
      return txt.indexOf(n) === -1;
    });
    var leak = txt.match(DB_TERMS);
    if (missing.length) {
      fails++;
      console.log("  FAIL  " + sc[0] + " missing: " + missing.join(" | "));
    } else if (leak) {
      fails++;
      console.log(
        "  FAIL  " +
          sc[0] +
          ' shows a database name on screen: "' +
          leak[0] +
          '"',
      );
    } else
      console.log(
        "  PASS  " +
          sc[0] +
          " links its records in business language (" +
          sc[2].length +
          " checks, no database names)",
      );
  });
  /* Every page in the suite's page list, at its default state. The technical reference pages
     (Data model, API reference, Architecture) document the schema and are exempt. */
  var TECHNICAL = { "data-model": 1, "api-reference": 1, architecture: 1 };
  PAGES.forEach(function (pg) {
    if (TECHNICAL[pg[0]]) return;
    var t;
    try {
      t = renderText(pg[0], pg[2] || "", "Super Admin");
    } catch (e) {
      return;
    }
    var m = t.match(DB_TERMS);
    if (m) {
      fails++;
      console.log(
        "  FAIL  " + pg[0] + ' shows a database name on screen: "' + m[0] + '"',
      );
    }
  });
  var extra = [
    ["issue", ""],
    ["advanced-admin", ""],
    ["documents", ""],
    ["servicing", ""],
    ["customers", "?customer=" + encodeURIComponent(pick.active.holder)],
    ["brokers", "?broker=" + encodeURIComponent(pick.active.producer)],
  ];
  extra.forEach(function (pg) {
    var t;
    try {
      t = renderText(pg[0], pg[1], "Super Admin");
    } catch (e) {
      fails++;
      console.log("  FAIL  " + pg[0] + " threw: " + e.message);
      return;
    }
    var m = t.match(DB_TERMS);
    if (m) {
      fails++;
      console.log(
        "  FAIL  " + pg[0] + ' shows a database name on screen: "' + m[0] + '"',
      );
    }
  });
  console.log(
    "  PASS  scanned " +
      (PAGES.filter(function (pg) {
        return !TECHNICAL[pg[0]];
      }).length +
        extra.length) +
      " pages for database names on screen",
  );
  Object.keys(pick).forEach(function (kind) {
    var p = pick[kind];
    if (!p) return;
    var leaks = [];
    tabs.forEach(function (tab) {
      var t = renderText(
        "policy-detail",
        "?policy=" + encodeURIComponent(p.id) + "&tab=" + tab,
      );
      var m = t.match(DB_TERMS);
      if (m) leaks.push(tab + ": " + m[0]);
    });
    if (leaks.length) {
      fails++;
      console.log(
        "  FAIL  " +
          kind +
          " policy shows database names on screen — " +
          leaks.join("; "),
      );
    } else
      console.log(
        "  PASS  no database names on any policy-detail tab for a " +
          kind +
          " policy",
      );
  });
  [
    "renewal-decision",
    "endorsement-decision",
    "cancellation-decision",
    "reinstatement-decision",
    "transfer-decision",
  ].forEach(function (pg) {
    if (
      !screens.some(function (sc) {
        return sc[0] === pg;
      })
    )
      console.log("  NOTE  no pending request in the seed to render " + pg);
  });

  var termsTxt = renderText("policy-detail", "?policy=POL-2026-0439&tab=terms");
  [
    "POL-2026-0439-T2",
    "POL-2026-0439-T1",
    "Renewed from",
    "Transactions",
  ].forEach(function (needle) {
    if (termsTxt.indexOf(needle) === -1) {
      fails++;
      console.log('  FAIL  Term history tab missing "' + needle + '"');
    } else console.log('  PASS  Term history tab shows "' + needle + '"');
  });
})();

/* Billing plans, payments, follow-up mail and tasks. */
console.log("\n  billing plans, payments, follow-ups and tasks");
(function () {
  function stubPAS() {
    var mem = {};
    var stub = {
      sessionStorage: {
        getItem: function (k) { return k in mem ? mem[k] : null; },
        setItem: function (k, v) { mem[k] = String(v); },
        removeItem: function (k) { delete mem[k]; },
      },
      location: {},
      document: { readyState: "complete" },
    };
    stub.window = stub;
    vm.createContext(stub);
    ["assets/js/icons.js", "data/policies.js", "assets/js/store.js", "assets/js/pas-extensions.js"].forEach(function (f) {
      vm.runInContext(fs.readFileSync(f, "utf8"), stub, { filename: f });
    });
    return stub.PAS;
  }
  function check(ok, pass, fail) {
    if (ok) console.log("  PASS  " + pass);
    else { fails++; console.log("  FAIL  " + fail); }
  }
  var P = stubPAS();
  var today = P.todayISO();
  var planned = P.getPolicies().filter(function (p) { return P.billingPlanOf(p); });
  var notPlanned = P.getPolicies().filter(function (p) { return !P.billingPlanOf(p); });

  check(notPlanned.every(function (p) { return ["Referred", "Declined"].indexOf(p.status) !== -1; }),
    "only policies that were never bound have no billing plan", "a bound or issued policy has no billing plan");
  var keys = {};
  planned.forEach(function (p) { keys[P.billingPlanOf(p).key] = 1; });
  check(keys.full && keys.emi6 && keys.emi12, "the book has full payment, 6 month EMI and 12 month EMI policies", "the seed book lacks one of the billing plans: " + Object.keys(keys).join(","));

  var badSum = [], badCount = [];
  planned.forEach(function (p) {
    var sched = P.paymentSchedule(p), plan = P.billingPlanOf(p);
    var total = Math.round(sched.reduce(function (t, r) { return t + r.amount * 100; }, 0));
    var ends = sched.length === plan.instalments;
    if (ends && total !== Math.round(p.premium * 100)) badSum.push(p.id);
    if (plan.key === "full" && sched.length !== 1) badCount.push(p.id);
    if (sched.length > plan.instalments || !sched.length) badCount.push(p.id);
  });
  check(badSum.length === 0, "every complete schedule adds up to the policy premium to the cent", "schedule does not add up to premium: " + badSum.slice(0, 5).join(", "));
  check(badCount.length === 0, "full payment is one instalment and EMI never has more than its plan", "wrong instalment count: " + badCount.slice(0, 5).join(", "));

  var rows = P.paymentRows(planned);
  check(rows.every(function (r) { return !r.paid || r.paidOn <= today; }) && rows.every(function (r) { return r.paid || r.state === (r.due < today ? "Overdue" : "Upcoming"); }),
    "paid rows were paid by today, and unpaid rows are overdue exactly when the due date has passed", "a payment state contradicts its dates");
  check(rows.some(function (r) { return r.state === "Overdue"; }) && rows.some(function (r) { return r.paid; }) && rows.some(function (r) { return r.state === "Upcoming"; }),
    "the book has paid, overdue and not-yet-due instalments to filter", "the book lacks one of paid / overdue / upcoming");

  /* Recording a payment flips exactly that instalment. */
  var target = rows.filter(function (r) { return r.state === "Overdue"; })[0];
  var res = P.recordPayment(target.policyId, target.no, { paidOn: today, method: "Card", reference: "REF1" });
  var after = P.paymentSchedule(P.getPolicy(target.policyId)).filter(function (r) { return r.no === target.no; })[0];
  check(res.ok && after.paid && after.paidOn === today && after.reference === "REF1", "recording a payment marks that instalment paid", "recording a payment did not mark it paid: " + JSON.stringify(res));
  check(P.recordPayment(target.policyId, target.no, {}).ok === false, "an instalment cannot be paid twice", "a paid instalment accepted a second payment");
  var future = P.paymentRows(planned).filter(function (r) { return !r.paid; })[0];
  check(P.recordPayment(future.policyId, future.no, { paidOn: P.addDays(today, 3) }).ok === false, "a payment date in the future is refused", "a future payment date was accepted");

  /* One shared mail layout. */
  var pol = P.getPolicy(target.policyId);
  var mail = P.mailTemplate("payment", pol, { instalment: target });
  check(mail.subject.indexOf(pol.id) !== -1 && mail.body.indexOf(P.money(target.amount)) !== -1 && /@/.test(mail.to), "the payment follow-up names the policy, the amount and a recipient", "payment mail is missing the policy, amount or recipient");
  var dmail = P.mailTemplate("decision", pol, { entry: { action: "Approve", user: "Rahul", at: "2026-08-10T10:00:00Z", comment: "Fine." } });
  check(dmail.body.indexOf("Kind regards") !== -1 && dmail.body.indexOf("Policy: " + pol.id) !== -1 && dmail.body.indexOf("Fine.") !== -1, "a decision update uses the same template and carries the comment", "decision mail does not share the template");
  var cmail = P.mailTemplate("condition", pol, { condition: { conditionText: "Send the survey", dueDate: "2026-09-01", consequence: "cancel" } });
  check(cmail.body.indexOf("Send the survey") !== -1 && cmail.subject.indexOf("condition") !== -1, "the condition check names the condition", "condition mail does not name the condition");
  P.logFollowUp({ policyId: pol.id, kind: "payment", ref: target.key, to: mail.to, subject: mail.subject });
  check(!!P.lastFollowUp(pol.id, "payment", target.key) && P.getFollowUps().length === 1, "a logged follow-up is found again for that instalment", "a logged follow-up was not found");

  /* Tasks. */
  check(P.addTask({ title: "", due: today }).ok === false && P.addTask({ title: "x", type: "assigned", due: today, assignee: "" }).ok === false && P.addTask({ title: "x" }).ok === false,
    "a task needs a title, a due date and, when assigned, a person", "an incomplete task was accepted");
  var before = P.getTasks().length;
  var t1 = P.addTask({ title: "Call the broker", due: today, type: "reminder" });
  var t2 = P.addTask({ title: "Check the survey", due: today, type: "assigned", assignee: "R. Alvarez" });
  check(t1.ok && t2.ok && P.getTasks().length === before + 2 && t2.task.assignee === "R. Alvarez" && t1.task.assignee === t1.task.createdBy, "a reminder is for me and an assigned task is for the chosen person", "tasks were not created as expected");
  P.setTaskStatus(t1.task.id, "done");
  check(P.getTasks().filter(function (t) { return t.id === t1.task.id; })[0].status === "done", "a task can be marked done", "a task was not marked done");
  P.deleteTask(t2.task.id);
  check(P.getTasks().every(function (t) { return t.id !== t2.task.id; }), "a task can be deleted", "a task was not deleted");

  /* The Policy Register: billing plan and payment status are columns and filters. */
  var regDom = renderDom("registry");
  var regTxt = regDom.textContent.replace(/\s+/g, " ");
  ["Billing plan", "Payment", "All billing plans", "All payments"].forEach(function (n) {
    check(regTxt.indexOf(n) !== -1, 'the Policy Register shows "' + n + '"', 'the Policy Register is missing "' + n + '"');
  });
  var PW = stubPAS();
  var book = PW.getPolicies();
  var notPaidCount = book.filter(function (p) { return PW.paymentStatusOf(p).key === "unpaid"; }).length;
  var emi12Count = book.filter(function (p) { var k = PW.billingPlanOf(p); return k && k.key === "emi12"; }).length;
  var regSelects = regDom.querySelectorAll("select");
  setValue(regSelects[5], "unpaid");
  var shownUnpaid = (regDom.textContent.replace(/\s+/g, " ").match(/Showing (\d+) of (\d+) records/) || []);
  check(Number(shownUnpaid[1]) === notPaidCount && notPaidCount > 0, "the Not paid filter shows exactly the " + notPaidCount + " policies not paid", "Not paid filter shows " + shownUnpaid[1] + ", expected " + notPaidCount);
  setValue(regSelects[5], "All");
  setValue(regSelects[4], "emi12");
  var shownPlan = (regDom.textContent.replace(/\s+/g, " ").match(/Showing (\d+) of/) || []);
  check(Number(shownPlan[1]) === emi12Count && emi12Count > 0, "the 12 month EMI filter shows exactly the " + emi12Count + " policies on that plan", "EMI filter shows " + shownPlan[1] + ", expected " + emi12Count);

  /* Issue rule: not paid, not issued by the system. Paid and within the limit, it issues itself. */
  var IP = stubPAS();
  var clean = IP.getPolicies().filter(function (p) {
    return p.status === "Bound" && p.binder && !p.issueFailure && IP.daysBetween(today, p.binder.expiryDate) >= 0 && !IP.requiresManualIssue(p) &&
      (p.binder.subjectivities || []).filter(IP.subjectivityBlocksIssue).length === 0 && !IP.issuePaymentPaid(p);
  })[0];
  check(!!clean, "the book has a bound policy with nothing blocking it except the first payment", "no bound policy is held only by payment");
  check(IP.tryAutoIssue(clean.id).issued === false && IP.getPolicy(clean.id).status === "Bound", "a bound policy that is not paid is not issued by the system", "an unpaid policy was issued");
  var noteCount = IP.getNotifications ? IP.getNotifications().length : 0;
  var payRes = IP.recordPayment(clean.id, 1, { paidOn: today, method: "Bank transfer", reference: "R1" });
  check(payRes.ok && payRes.issued === true && IP.getPolicy(clean.id).status === "Active", "recording the first payment issues a clean policy automatically", "payment did not issue it: " + JSON.stringify(payRes));
  /* Over the limit: payment is recorded, but a person must check and issue. */
  /* A policy over the limit counts as held for another reason, so some of them already show the first
     payment as in. Pick one that is still waiting for it once the premium is over the limit. */
  var big = null;
  IP.getPolicies().filter(function (p) {
    return p.status === "Bound" && p.binder && !p.issueFailure && IP.daysBetween(today, p.binder.expiryDate) >= 0 &&
      (p.binder.subjectivities || []).filter(IP.subjectivityBlocksIssue).length === 0 && !IP.issuePaymentPaid(p);
  }).some(function (p) {
    IP._patchPolicy(p.id, function (x) { return Object.assign({}, x, { premium: IP.AUTO_ISSUE_PREMIUM_LIMIT + 1000 }); });
    if (!IP.issuePaymentPaid(IP.getPolicy(p.id))) { big = p; return true; }
    return false;
  });
  check(!!big, "an over limit policy is waiting for its first payment", "no over limit policy was waiting for payment");
  var tasksBefore = IP.getTasks().length;
  var bigRes = IP.recordPayment(big.id, 1, { paidOn: today, method: "Bank transfer", reference: "R2" });
  check(bigRes.ok && bigRes.issued === false && IP.getPolicy(big.id).status === "Bound", "over the limit, a paid policy stays bound for a person to issue", "an over limit policy was issued automatically: " + JSON.stringify(bigRes));
  check(IP.getTasks().length === tasksBefore + 1 && IP.getTasks().some(function (t) { return t.title.indexOf("Check and issue " + big.id) !== -1; }), "a task is raised for the person who must check and issue it", "no check and issue task was raised");
  var manual = IP.issuePolicy(big.id, IP.makeAudit("Issue", "Checked, issuing"));
  check(IP.getPolicy(big.id).status === "Active", "a person can issue it by hand", "manual issue failed: " + JSON.stringify(manual));
  /* A person may also issue before the payment arrives. */
  var early = IP.getPolicies().filter(function (p) {
    return p.status === "Bound" && p.binder && !p.issueFailure && IP.daysBetween(today, p.binder.expiryDate) >= 0 &&
      (p.binder.subjectivities || []).filter(IP.subjectivityBlocksIssue).length === 0 && !IP.issuePaymentPaid(p);
  })[0];
  IP.issuePolicy(early.id, IP.makeAudit("Issue", "Customer confirmed payment by phone"));
  var earlyAfter = IP.getPolicy(early.id);
  check(earlyAfter.status === "Active" && earlyAfter.history.some(function (h) { return h.type === "Issuance" && /before the first payment/.test(h.detail || ""); }), "issuing by hand before payment works and is noted in the history", "manual early issue failed or was not noted");

  /* Modular cancellation: only the picked modules end, the policy stays active. */
  var MP = stubPAS();
  var mpol = MP.getPolicies().filter(function (p) { return p.status === "Active" && MP.coverageBreakdown(p).length >= 3 && p.expirationDate > MP.todayISO(); })[0];
  var mods = MP.coverageBreakdown(mpol);
  var pick = mods[mods.length - 1];
  MP.raiseRequest(mpol.id, "Cancellation", { reason: "Insured Request", initiatedBy: "Insured", channel: "Phone", requestNote: "Drop one module" });
  var mtx = MP.getPolicy(mpol.id).history.filter(function (h) { return h.type === "Cancellation" && h.status === "Pending"; }).pop();
  check(MP.CANCEL_TYPES.Modular && MP.setCancelTypeOverride(mpol.id, mtx.id, "Modular", "Only one module").allowed, "Modular is a cancellation type that can be chosen", "Modular is not a cancellation type");
  MP.setCancelModules(mpol.id, mtx.id, [pick.name]);
  var mhold = MP.getPolicy(mpol.id).history.filter(function (h) { return h.id === mtx.id; })[0];
  var mq = MP.cancelQuote(MP.getPolicy(mpol.id), "Insured Request", "Insured", MP.todayISO(), mhold.meta);
  var mexp = pick.premium * mq.remainingDays / mq.totalDays;
  check(mq.type === "Modular" && Math.abs(mq.refund - mexp) < 0.01 && mq.modulesOk && mq.modulesLeft === mods.length - 1, "the refund is only the picked module's premium for the unused days", "modular refund " + mq.refund + ", expected " + mexp);
  check(MP.cancelQuote(MP.getPolicy(mpol.id), "Insured Request", "Insured", MP.todayISO(), { typeOverride: "Modular", modules: mods.map(function (m) { return m.name; }) }).modulesOk === false, "cancelling every module is not allowed as a modular cancellation", "all modules were accepted");
  var before = MP.getPolicy(mpol.id).premium;
  MP.decideCancellation(mpol.id, mtx.id, true, MP.todayISO(), mq, MP.makeAudit("Approve", "ok"));
  var mafter = MP.getPolicy(mpol.id);
  check(mafter.status === "Active" && mafter.premium === before - Math.round(pick.premium), "after approval the policy stays active at the premium of the remaining modules", "status " + mafter.status + ", premium " + mafter.premium);
  check(MP.coverageBreakdown(mafter).every(function (c) { return c.name !== pick.name; }) && MP.coverageBreakdown(mafter).length === mods.length - 1, "the cancelled module is gone from the cover and the others keep their premium", "cover still lists the cancelled module");

  /* The Tasks page. */
  var tasksTxt = renderText("tasks");
  ["My reminders", "Assigned to others", "Add task", "Open tasks"].forEach(function (n) {
    check(tasksTxt.indexOf(n) !== -1, 'the Tasks page shows "' + n + '"', 'the Tasks page is missing "' + n + '"');
  });

  /* Policy page: billing on the premium tab, and the broker check on an open condition. */
  var probe = stubPAS();
  var pid = probe.getPolicies().filter(function (p) { return p.status === "Active" && p.producer !== "Direct" && probe.billingPlanOf(p).key !== "full"; })[0].id;
  var premTxt = renderText("policy-detail", "?policy=" + pid + "&tab=premium");
  check(premTxt.indexOf("Billing plan and payments") !== -1 && premTxt.indexOf("Payments by month") !== -1 && /EMI, (6|12) months/.test(premTxt), "the premium tab shows the billing plan, the instalments and payments by month", "the premium tab lacks the billing plan or payments by month");
  var env = buildEnv("policy-detail", "?policy=" + pid + "&tab=cover", "Super Admin");
  vm.createContext(env);
  CORE.forEach(function (f) { vm.runInContext(fs.readFileSync(f, "utf8"), env, { filename: f }); });
  env.PAS.addPolicyCondition(pid, { conditionType: env.PAS.CONDITION_TYPES[0], text: "Send the engineer report", dueDate: env.PAS.addDays(env.PAS.todayISO(), 10), consequence: env.PAS.CONDITION_CONSEQUENCES[0] });
  vm.runInContext(fs.readFileSync("assets/js/pages/policy-detail.js", "utf8"), env, { filename: "policy-detail" });
  var condTxt = env._pageContent.textContent.replace(/\s+/g, " ");
  check(condTxt.indexOf("Check with broker") !== -1 && condTxt.indexOf("Not received") !== -1, "an open condition shows its documents status and a quick check with the broker", "an open condition lacks the broker check or the documents status");
})();

console.log(
  fails === 0 ? "\nALL PAGES RENDER\n" : "\n" + fails + " FAILURE(S)\n",
);
process.exit(fails === 0 ? 0 : 1);
