/* Tasks: personal reminders, and work given to other people. Reminders are also created from the
   follow-up emails on the Premium tab and open policy conditions. */
(function () {
  "use strict";
  var PAS = window.PAS, ui = PAS.ui;

  var VIEWS = [["mine", "My reminders"], ["given", "Assigned to others"], ["forme", "Assigned to me"], ["all", "All tasks"]];
  var SHOW = [["open", "Open"], ["done", "Done"], ["all", "All"]];
  var PRIORITY_TONE = { High: "red", Normal: "gray", Low: "blue" };

  function render() {
    var me = PAS.getActingIdentity();
    var params = new URLSearchParams(location.search);
    var view = VIEWS.some(function (v) { return v[0] === params.get("view"); }) ? params.get("view") : "mine";
    var show = "open";

    var page = ui.h("div", {});
    page.appendChild(ui.pageHeader({
      icon: "check-square", tone: "indigo", title: "Task management", sub: "Your reminders and the work you have given to others",
      what: "A reminder is a task for you. Assigning a task gives it to someone else and keeps it on your list until it is done.",
      why: "Follow-ups on payments and policy conditions become tasks, so nothing waits on memory.",
    }));

    var kpiWrap = ui.h("div", {});
    page.appendChild(kpiWrap);

    /* ---- new task: opens in a popup ---- */
    function openNewTask() {
      var dlg = null;
      var typeSel = ui.h("select", { class: "field-input select-fixed", "aria-label": "Task type" });
      [["reminder", "Reminder for me"], ["assigned", "Assign to someone"]].forEach(function (o) { typeSel.appendChild(ui.h("option", { value: o[0] }, o[1])); });
      var titleInput = ui.h("input", { class: "field-input", type: "text", placeholder: "What needs doing?", "aria-label": "Task title" });
      var dueInput = ui.h("input", { class: "field-input", type: "date", value: PAS.addDays(PAS.todayISO(), 1), "aria-label": "Due date" });
      var prioSel = ui.h("select", { class: "field-input select-fixed", "aria-label": "Priority" });
      PAS.TASK_PRIORITIES.forEach(function (p) { prioSel.appendChild(ui.h("option", { value: p }, p)); });
      prioSel.value = "Normal";
      var assigneeSel = ui.h("select", { class: "field-input select-fixed", "aria-label": "Assign to" });
      PAS.TASK_ASSIGNEES().forEach(function (n) { assigneeSel.appendChild(ui.h("option", { value: n }, n)); });
      var policyInput = ui.h("input", { class: "field-input", type: "text", placeholder: "e.g. POL-2026-02233", "aria-label": "Related policy" });
      var notesInput = ui.h("input", { class: "field-input", type: "text", placeholder: "Optional notes", "aria-label": "Notes" });
      var msg = ui.h("div", { class: "field-hint" });
      var assigneeField = ui.field({ label: "Assign to" }, assigneeSel);
      function syncType() { assigneeField.style.display = typeSel.value === "assigned" ? "" : "none"; }
      typeSel.addEventListener("change", syncType);
      syncType();
      var addBtn = ui.h("button", { class: "btn tone-primary", type: "button" }, "Add task");
      addBtn.addEventListener("click", function () {
        var pid = policyInput.value.trim();
        if (pid && !PAS.getPolicy(pid)) { msg.textContent = "No policy with the number " + pid + "."; return; }
        var res = PAS.addTask({ title: titleInput.value, type: typeSel.value, assignee: assigneeSel.value, due: dueInput.value, priority: prioSel.value, policyId: pid || null, notes: notesInput.value });
        if (!res.ok) { msg.textContent = res.error; return; }
        view = typeSel.value === "assigned" ? "given" : "mine";
        show = "open";
        if (dlg) dlg.close();
        tabRow.setActive(view);
        refresh();
        ui.renderToast({ title: "Task added", detail: titleInput.value.trim(), tone: "green" });
      });
      var cancelBtn = ui.h("button", { class: "btn", type: "button" }, "Cancel");
      cancelBtn.addEventListener("click", function () { if (dlg) dlg.close(); });
      var body = ui.h("div", {});
      body.appendChild(ui.h("div", { class: "faint-note mb-9" }, "Add a reminder for yourself, or assign a task to a colleague."));
      [ui.field({ label: "Type" }, typeSel), ui.field({ label: "Task" }, titleInput), ui.field({ label: "Due" }, dueInput), ui.field({ label: "Priority" }, prioSel), assigneeField,
        ui.field({ label: "Policy (optional)" }, policyInput), ui.field({ label: "Notes" }, notesInput)].forEach(function (fld) { body.appendChild(fld); });
      body.appendChild(msg);
      dlg = ui.drawer({ width: 480, header: "New task", body: body, footer: [cancelBtn, addBtn] });
      dlg.open();
    }
    var addTaskBtn = ui.h("button", { class: "btn tone-primary", type: "button" }, [PAS.icon("plus", { size: 13 }), document.createTextNode(" Add task")]);
    addTaskBtn.addEventListener("click", openNewTask);
    var actionRow = ui.h("div", { style: { display: "flex", justifyContent: "flex-end", margin: "4px 0 0" } });
    actionRow.appendChild(addTaskBtn);
    page.appendChild(actionRow);

    /* ---- list ---- */
    var tabRow = ui.tabs({ items: VIEWS.map(function (v) { return { key: v[0], label: v[1] }; }), active: view, onChange: function (k) { view = k; refresh(); } });
    tabRow.style.marginTop = "16px";
    page.appendChild(tabRow);
    var showRow = ui.h("div", { class: "chip-row", role: "group", "aria-label": "Show tasks", style: { marginBottom: "10px" } });
    page.appendChild(showRow);
    var listWrap = ui.h("div", {});
    page.appendChild(listWrap);

    function inView(t) {
      if (view === "mine") return t.type === "reminder" && t.createdBy === me;
      if (view === "given") return t.type === "assigned" && t.createdBy === me;
      if (view === "forme") return t.type === "assigned" && t.assignee === me;
      return t.createdBy === me || t.assignee === me;
    }
    function refresh() {
      var all = PAS.getTasks().filter(inView);
      var today = PAS.todayISO();
      var all2 = PAS.getTasks().filter(function (t) { return t.createdBy === me || t.assignee === me; });
      var open = all2.filter(function (t) { return t.status === "open"; });
      kpiWrap.innerHTML = "";
      kpiWrap.appendChild(ui.kpiRow([
        { label: "Open tasks", value: open.length, tone: "indigo", tip: "Everything open that you made or that was given to you." },
        { label: "Overdue", value: open.filter(function (t) { return t.due < today; }).length, tone: open.some(function (t) { return t.due < today; }) ? "red" : "gray", tip: "Open and past the due date." },
        { label: "Due this week", value: open.filter(function (t) { return t.due >= today && t.due <= PAS.addDays(today, 7); }).length, tone: "amber", tip: "Open and due in the next 7 days." },
        { label: "Given to others", value: open.filter(function (t) { return t.type === "assigned" && t.createdBy === me; }).length, tone: "blue", tip: "Open tasks you assigned to someone else." },
        { label: "Done", value: all2.filter(function (t) { return t.status === "done"; }).length, tone: "green", tip: "Completed tasks." },
      ]));
      showRow.innerHTML = "";
      SHOW.forEach(function (s) {
        var b = ui.h("button", { class: "chip" + (show === s[0] ? " active" : ""), type: "button", "aria-pressed": show === s[0] ? "true" : "false" }, s[1]);
        b.addEventListener("click", function () { show = s[0]; refresh(); });
        showRow.appendChild(b);
      });
      var rows = all.filter(function (t) { return show === "all" || t.status === show; }).sort(function (a, b) {
        if (a.status !== b.status) return a.status === "open" ? -1 : 1;
        return a.due < b.due ? -1 : a.due > b.due ? 1 : 0;
      });
      listWrap.innerHTML = "";
      listWrap.appendChild(ui.dataTable({
        columns: ["Task", "Type", "For", "Due", "Priority", "Policy", "Status", ""],
        rows: rows.map(function (t) {
          var title = ui.h("span", {});
          title.appendChild(ui.h("strong", {}, t.title));
          if (t.notes) title.appendChild(ui.h("div", { class: "faint-note" }, t.notes));
          var dueCell = ui.h("span", { style: { display: "inline-flex", gap: "6px", alignItems: "center" } }, [document.createTextNode(PAS.fmtDate(t.due))]);
          if (t.status === "open" && t.due < today) dueCell.appendChild(ui.pill("red", "Overdue"));
          var pol = t.policyId ? ui.h("a", { class: "cell-id", href: "policy-detail.html?policy=" + encodeURIComponent(t.policyId) }, t.policyId) : "—";
          var actions = ui.h("span", { style: { display: "inline-flex", gap: "6px" } });
          var toggle = ui.h("button", { class: "btn small", type: "button" }, t.status === "open" ? "Mark done" : "Reopen");
          toggle.addEventListener("click", function () { PAS.setTaskStatus(t.id, t.status === "open" ? "done" : "open"); refresh(); });
          var del = ui.h("button", { class: "btn small", type: "button", "aria-label": "Delete task " + t.title }, "Delete");
          del.addEventListener("click", function () { PAS.deleteTask(t.id); refresh(); });
          actions.appendChild(toggle); actions.appendChild(del);
          return [title, t.type === "assigned" ? "Assigned" : "Reminder", t.assignee === me ? "Me" : t.assignee, dueCell, ui.pill(PRIORITY_TONE[t.priority] || "gray", t.priority), pol, ui.pill(t.status === "done" ? "green" : "amber", t.status === "done" ? "Done" : "Open"), actions];
        }),
        wrapCells: true,
        emptyText: show === "done" ? "Nothing has been completed yet." : "Nothing here. Use Add task, or follow up on a payment from a policy.",
      }));
    }
    refresh();

    var root = document.getElementById("page-content");
    root.innerHTML = "";
    root.appendChild(ui.screen("tasks", page));
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", render);
  else render();
})();
