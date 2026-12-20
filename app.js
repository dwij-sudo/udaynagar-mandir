(function () {
  "use strict";

  const firebaseConfig = {
    apiKey: "AIzaSyDnYwifT5UuzDnkMCN7Dz4TUDiv_An9qak",
    authDomain: "attendance-sabha-games.firebaseapp.com",
    projectId: "attendance-sabha-games",
    storageBucket: "attendance-sabha-games.firebasestorage.app",
    messagingSenderId: "620210828102",
    appId: "1:620210828102:web:b47e63cd539d4a35496b47"
  };

  firebase.initializeApp(firebaseConfig);
  const auth = firebase.auth();
  const db = firebase.firestore();
  db.settings({ ignoreUndefinedProperties: true });
  db.enablePersistence({ synchronizeTabs: true }).catch(() => {});

  const INITIAL_STUDENTS = [
    "Bavadiya Param","Aarav Viyani","Gondaliya Zenith","Harsoda Devya","Harsoda Krishiv",
    "Humbal Hetansh","Kamani Pujya","Kansagara Krishiv","Kathiriya Diyansh","Kava Manav",
    "Kotadiya Hit","Majevadiya Aaryan","Majevadiya Daksh","Makwana Yogi","Pambhar Mantra",
    "Pitroda Mihir","Pitroda Naitik","Pitroda Priyansh","Rajnish Raj","Rakholiya Dikshit",
    "Rakholiya Riyan","Rakholiya Shreet","Ramani Dhyey","Ramani Yuvraj","Rana Arjundev",
    "Rana Devendra","Ranganiya Smit","Rayjada Aaryraj","Rudra","Solanki Shakti",
    "Tamta Bhautick","Thummar Maan","Vadodariya Devanshu","Vadodariya Harsil","Vara Darsh",
    "Unagar Anant","Jatakiya Purv","Tank Parth","Hetansh Viradiya","Vatsal Parmar",
    "Chotaliya Krishna","Dhudhatra Jeel","Mitransh Thummar","Vaghela Sarthak","Jotaniya Jay",
    "Fataniya Ghanshyam","Dholakiya Vaibhav","Gujariya Ruvin","Dhandhriya Mitansh",
    "Gondaliya Naksh","Sudra","Rudra","Fachra Tirth","Shishangita Harsh","Mulashiya Dhrutik",
    "Pruthviraj Vadher","Savaliya Parv","Vaghasiya Jay","Aghera Sahaj","Kush Gondaliya","Shivansh"
  ];

  let students = [];
  let attendanceRecords = [];
  let games = [];
  let currentUser = null;
  let editingStudentId = null;
  let editingGameId = null;
  let unsubscribe = [];

  const $ = id => document.getElementById(id);
  const today = () => {
    const d = new Date();
    const offset = d.getTimezoneOffset();
    return new Date(d.getTime() - offset * 60000).toISOString().slice(0, 10);
  };
  const escapeHtml = value => String(value ?? "").replace(/[&<>"']/g, c => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#039;" })[c]);
  const displayName = () => currentUser?.displayName || (currentUser?.email === "hiren@login.com" ? "Hiren Jatakiya" : "Dwij Malaviya");

  function showView(name) {
    document.querySelectorAll(".view-page").forEach(page => page.classList.add("hidden"));
    const page = $(name + "Page");
    if (page) page.classList.remove("hidden");
    if (name === "dashboard") $("dashboard").classList.remove("hidden");
    document.querySelectorAll(".desktop-nav .nav-link").forEach(link => {
      link.classList.toggle("active", link.dataset.nav === name);
    });
  }

  document.querySelectorAll("[data-nav]").forEach(button => {
    button.addEventListener("click", () => {
      const name = button.dataset.nav;
      showView(name);
      if (name === "attendance") loadAttendanceDate($("attendanceDate").value);
      if (name === "history") renderHistory();
      if (name === "games") renderGames();
      if (name === "pdf") $("pdfDate").value = $("attendanceDate").value || today();
    });
  });

  $("themeButton").addEventListener("click", () => {
    document.body.classList.toggle("dark");
    localStorage.setItem("theme", document.body.classList.contains("dark") ? "dark" : "light");
  });
  if (localStorage.getItem("theme") === "dark") document.body.classList.add("dark");

  $("loginForm").addEventListener("submit", async event => {
    event.preventDefault();
    $("loginError").textContent = "";
    try {
      await auth.signInWithEmailAndPassword($("loginEmail").value.trim(), $("loginPassword").value);
    } catch (error) {
      $("loginError").textContent = error.code === "auth/invalid-credential" ? "Incorrect email or password." : error.message;
    }
  });

  $("logoutButton").addEventListener("click", () => auth.signOut());
  $("topLogoutButton").addEventListener("click", () => auth.signOut());

  auth.onAuthStateChanged(async user => {
    if (!user) {
      currentUser = null;
      $("loginView").classList.remove("hidden");
      $("mainView").classList.add("hidden");
      unsubscribe.forEach(fn => fn());
      unsubscribe = [];
      return;
    }
    try {
      const allowed = await db.collection("authorisedUsers").doc(user.uid).get();
      if (!allowed.exists) {
        await auth.signOut();
        $("loginError").textContent = "This account is not authorised.";
        return;
      }
      currentUser = user;
      $("loginView").classList.add("hidden");
      $("mainView").classList.remove("hidden");
      $("welcomeText").textContent = "Welcome, " + displayName();
      await seedStudents();
      startListeners();
      $("attendanceDate").value = today();
      $("pdfDate").value = today();
      showView("dashboard");
    } catch (error) {
      await auth.signOut();
      $("loginError").textContent = "Unable to verify access: " + error.message;
    }
  });

  async function seedStudents() {
    const metaRef = db.collection("meta").doc("initialSeed");
    const meta = await metaRef.get();
    if (meta.exists) return;
    await db.runTransaction(async transaction => {
      const current = await metaRef.get();
      if (current.exists) return;
      INITIAL_STUDENTS.forEach((name, index) => {
        const roll = index + 1;
        const id = String(roll).padStart(3, "0");
        const ref = db.collection("students").doc(id);
        transaction.set(ref, {
          rollNumber: roll,
          name,
          active: true,
          createdAt: firebase.firestore.FieldValue.serverTimestamp(),
          updatedAt: firebase.firestore.FieldValue.serverTimestamp()
        }, { merge: true });
      });
      transaction.set(metaRef, {
        seeded: true,
        seededAt: firebase.firestore.FieldValue.serverTimestamp()
      });
    });
  }

  function startListeners() {
    unsubscribe.push(db.collection("students").where("active", "==", true).orderBy("rollNumber").onSnapshot(snapshot => {
      students = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
      $("studentCount").textContent = students.length;
      renderStudents();
      renderAttendanceList();
      renderWinnerList();
    }, handleSnapshotError));

    unsubscribe.push(db.collection("attendance").orderBy("date", "desc").onSnapshot(snapshot => {
      attendanceRecords = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
      const latest = attendanceRecords[0];
      $("latestDate").textContent = latest ? latest.date : "Not recorded";
      $("latestCount").textContent = latest ? latest.totalPresent : "—";
      renderHistory();
    }, handleSnapshotError));

    unsubscribe.push(db.collection("games").orderBy("date", "desc").onSnapshot(snapshot => {
      games = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
      renderGames();
    }, handleSnapshotError));

    db.enableNetwork().catch(() => {});
  }

  function handleSnapshotError(error) {
    $("syncStatus").textContent = "Sync error: " + error.message;
  }

  db.collection("students").onSnapshot(() => {
    $("syncStatus").textContent = "Synced";
  }, error => {
    $("syncStatus").textContent = navigator.onLine ? "Sync error" : "Offline - changes pending";
  });
  window.addEventListener("offline", () => { $("syncStatus").textContent = "Offline - changes pending"; });
  window.addEventListener("online", () => { $("syncStatus").textContent = "Back online - syncing"; });

  function renderStudents() {
    const term = ($("studentSearch").value || "").trim().toLowerCase();
    const visible = students.filter(student =>
      String(student.rollNumber).includes(term) || student.name.toLowerCase().includes(term)
    );
    $("studentsTotal").textContent = students.length + " students";
    $("studentRows").innerHTML = visible.map(student => `
      <tr>
        <td>${escapeHtml(student.rollNumber)}</td>
        <td>${escapeHtml(student.name)}</td>
        <td><div class="row-actions">
          <button class="secondary" data-edit-student="${escapeHtml(student.id)}">Edit</button>
          <button class="danger" data-delete-student="${escapeHtml(student.id)}">Delete</button>
        </div></td>
      </tr>`).join("");
  }

  $("studentSearch").addEventListener("input", renderStudents);
  $("addStudentButton").addEventListener("click", () => openStudentDialog());

  function openStudentDialog(studentId) {
    editingStudentId = studentId || null;
    const student = studentId ? students.find(item => item.id === studentId) : null;
    $("studentDialogTitle").textContent = student ? "Edit Student" : "Add Student";
    $("studentRoll").value = student ? student.rollNumber : nextRollNumber();
    $("studentName").value = student ? student.name : "";
    $("studentDialog").showModal();
  }

  function nextRollNumber() {
    const used = new Set(students.map(student => Number(student.rollNumber)));
    let roll = 1;
    while (used.has(roll)) roll++;
    return roll;
  }

  $("studentRows").addEventListener("click", event => {
    const editId = event.target.dataset.editStudent;
    const deleteId = event.target.dataset.deleteStudent;
    if (editId) openStudentDialog(editId);
    if (deleteId) deleteStudent(deleteId);
  });

  $("studentForm").addEventListener("submit", async event => {
    event.preventDefault();
    if (event.submitter?.value !== "save") return;
    const rollNumber = Number($("studentRoll").value);
    const name = $("studentName").value.trim();
    if (!name || !Number.isInteger(rollNumber) || rollNumber < 1) return;
    const duplicate = students.find(student =>
      student.rollNumber === rollNumber && student.id !== editingStudentId
    );
    if (duplicate) {
      alert("That roll number is already in use.");
      return;
    }
    const id = editingStudentId || String(rollNumber).padStart(3, "0");
    await db.collection("students").doc(id).set({
      rollNumber,
      name,
      active: true,
      updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
      updatedBy: displayName(),
      createdAt: editingStudentId ? (await db.collection("students").doc(id).get()).data()?.createdAt || firebase.firestore.FieldValue.serverTimestamp() : firebase.firestore.FieldValue.serverTimestamp()
    }, { merge: true });
    $("studentDialog").close();
  });

  async function deleteStudent(id) {
    const student = students.find(item => item.id === id);
    if (!student || !confirm(`Delete ${student.name}? Previous attendance and game history will be preserved.`)) return;
    await db.collection("students").doc(id).set({
      active: false,
      updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
      updatedBy: displayName()
    }, { merge: true });
  }

  $("attendanceDate").addEventListener("change", () => loadAttendanceDate($("attendanceDate").value));
  $("attendanceSearch").addEventListener("input", renderAttendanceList);

  async function loadAttendanceDate(date) {
    if (!date) return;
    const doc = await db.collection("attendance").doc(date).get();
    const selected = new Set(doc.exists ? doc.data().studentIds || [] : []);
    $("attendanceStatus").textContent = doc.exists ? `Saved - ${doc.data().totalPresent} present` : "Not Recorded";
    $("attendanceList").querySelectorAll("input[type=checkbox]").forEach(input => {
      input.checked = selected.has(input.dataset.id);
    });
    updatePresentTotal();
  }

  function renderAttendanceList() {
    const term = ($("attendanceSearch").value || "").trim().toLowerCase();
    const visible = students.filter(student =>
      student.name.toLowerCase().includes(term) || String(student.rollNumber).includes(term)
    );
    $("attendanceList").innerHTML = visible.map(student => `
      <label class="check-row">
        <input type="checkbox" data-id="${escapeHtml(student.id)}">
        <span><b>${escapeHtml(student.rollNumber)}</b> - ${escapeHtml(student.name)}</span>
      </label>`).join("");
    $("attendanceList").querySelectorAll("input").forEach(input => input.addEventListener("change", updatePresentTotal));
  }

  $("selectAllButton").addEventListener("click", () => {
    $("attendanceList").querySelectorAll("input").forEach(input => { input.checked = true; });
    updatePresentTotal();
  });
  $("clearAllButton").addEventListener("click", () => {
    $("attendanceList").querySelectorAll("input").forEach(input => { input.checked = false; });
    updatePresentTotal();
  });

  function updatePresentTotal() {
    const count = $("attendanceList").querySelectorAll("input:checked").length;
    $("presentTotal").textContent = count + " present";
  }

  $("saveAttendanceButton").addEventListener("click", saveAttendance);
  async function saveAttendance() {
    const date = $("attendanceDate").value;
    if (!date) return alert("Select an attendance date.");
    const selected = [...$("attendanceList").querySelectorAll("input:checked")];
    const selectedIds = selected.map(input => input.dataset.id);
    const snapshots = selectedIds.map(id => {
      const student = students.find(item => item.id === id);
      return { id, rollNumber: student.rollNumber, name: student.name };
    });
    const existing = await db.collection("attendance").doc(date).get();
    await db.collection("attendance").doc(date).set({
      date,
      dateId: date,
      studentIds: selectedIds,
      students: snapshots,
      rollNumbers: snapshots.map(item => item.rollNumber),
      names: snapshots.map(item => item.name),
      totalPresent: snapshots.length,
      createdAt: existing.exists ? existing.data().createdAt || firebase.firestore.FieldValue.serverTimestamp() : firebase.firestore.FieldValue.serverTimestamp(),
      updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
      savedBy: displayName(),
      updatedBy: displayName()
    }, { merge: true });
    $("attendanceStatus").textContent = `Saved - ${snapshots.length} present`;
  }

  $("attendancePdfButton").addEventListener("click", () => generatePdf($("attendanceDate").value));
  $("generatePdfButton").addEventListener("click", () => generatePdf($("pdfDate").value));

  async function generatePdf(date) {
    if (!date) return alert("Select an attendance date.");
    const docRef = await db.collection("attendance").doc(date).get();
    if (!docRef.exists) return alert("Save attendance for this date before generating a PDF.");
    const record = docRef.data();
    const { jsPDF } = window.jspdf;
    const pdf = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
    let y = 20;
    pdf.setFont("helvetica", "bold");
    pdf.setFontSize(16);
    pdf.text("PRESENT STUDENTS LIST", 105, y, { align: "center" });
    y += 10;
    pdf.setFontSize(11);
    pdf.text("Attendance date: " + record.date, 14, y);
    y += 8;
    pdf.setFont("helvetica", "bold");
    pdf.text("Serial", 14, y);
    pdf.text("Roll Number", 38, y);
    pdf.text("Student Name", 70, y);
    y += 5;
    pdf.line(14, y, 196, y);
    y += 6;
    pdf.setFont("helvetica", "normal");
    record.students.forEach((student, index) => {
      if (y > 275) {
        pdf.addPage();
        y = 20;
      }
      pdf.text(String(index + 1), 14, y);
      pdf.text(String(student.rollNumber), 38, y);
      pdf.text(student.name, 70, y);
      y += 7;
    });
    y += 4;
    pdf.setFont("helvetica", "bold");
    pdf.text("Total present students: " + record.totalPresent, 14, y);
    pdf.save("Present-Students-" + record.date + ".pdf");
  }

  function renderHistory(filterDate) {
    const filter = filterDate || $("historySearch").value;
    const visible = attendanceRecords.filter(record => !filter || record.date === filter);
    $("historyList").innerHTML = visible.length ? visible.map(record => `
      <article class="record-card">
        <h3>${escapeHtml(record.date)}</h3>
        <p>${escapeHtml(record.totalPresent)} present students</p>
        <p>Saved by: ${escapeHtml(record.savedBy || record.updatedBy || "Unknown")}</p>
        <p>Last updated: ${formatTimestamp(record.updatedAt)}</p>
        <div class="card-actions">
          <button class="secondary" data-view-attendance="${escapeHtml(record.id)}">View Details</button>
          <button class="secondary" data-edit-attendance="${escapeHtml(record.id)}">Edit</button>
          <button class="primary" data-pdf-attendance="${escapeHtml(record.id)}">Generate PDF Again</button>
        </div>
      </article>`).join("") : '<div class="record-card"><p>No attendance records found.</p></div>';
  }
  $("historySearch").addEventListener("input", () => renderHistory());
  $("historyList").addEventListener("click", event => {
    const viewId = event.target.dataset.viewAttendance;
    const editId = event.target.dataset.editAttendance;
    const pdfId = event.target.dataset.pdfAttendance;
    if (viewId) showAttendanceDetails(viewId);
    if (editId) editAttendance(editId);
    if (pdfId) generatePdf(pdfId);
  });

  function formatTimestamp(timestamp) {
    if (!timestamp) return "Unknown";
    const date = timestamp.toDate ? timestamp.toDate() : new Date(timestamp);
    return isNaN(date.getTime()) ? "Unknown" : date.toLocaleString();
  }

  function showAttendanceDetails(dateId) {
    const record = attendanceRecords.find(item => item.id === dateId);
    if (!record) return;
    $("detailsTitle").textContent = "Attendance - " + record.date;
    $("detailsBody").innerHTML = `
      <p><b>Total present: ${record.totalPresent}</b></p>
      <ol>${record.students.map(student => `<li>${escapeHtml(student.rollNumber)} - ${escapeHtml(student.name)}</li>`).join("")}</ol>`;
    $("detailsDialog").showModal();
  }
  $("closeDetailsButton").addEventListener("click", () => $("detailsDialog").close());

  async function editAttendance(dateId) {
    if (!confirm("Edit this historical attendance record?")) return;
    $("attendanceDate").value = dateId;
    showView("attendance");
    await loadAttendanceDate(dateId);
  }

  $("addGameButton").addEventListener("click", () => openGameDialog());
  $("gameNameFilter").addEventListener("input", renderGames);
  $("gameDateFilter").addEventListener("input", renderGames);
  $("winnerSearch").addEventListener("input", renderWinnerList);

  function openGameDialog(gameId) {
    editingGameId = gameId || null;
    const game = gameId ? games.find(item => item.id === gameId) : null;
    $("gameDialogTitle").textContent = game ? "Edit Game" : "Add Game";
    $("gameName").value = game?.name || "";
    $("gameDate").value = game?.date || today();
    $("gamePosition").value = game?.position || "";
    $("gameRemarks").value = game?.remarks || "";
    renderWinnerList(new Set(game?.winnerIds || []));
    $("gameDialog").showModal();
  }

  function renderWinnerList(selectedIds) {
    const term = ($("winnerSearch").value || "").trim().toLowerCase();
    const selected = selectedIds || new Set([...$("winnerList").querySelectorAll("input:checked")].map(input => input.dataset.id));
    const visible = students.filter(student => student.name.toLowerCase().includes(term) || String(student.rollNumber).includes(term));
    $("winnerList").innerHTML = visible.map(student => `
      <label class="check-row">
        <input type="checkbox" data-id="${escapeHtml(student.id)}" ${selected.has(student.id) ? "checked" : ""}>
        <span>${escapeHtml(student.rollNumber)} - ${escapeHtml(student.name)}</span>
      </label>`).join("");
  }

  $("gameForm").addEventListener("submit", async event => {
    event.preventDefault();
    if (event.submitter?.value !== "save") return;
    const name = $("gameName").value.trim();
    const date = $("gameDate").value;
    if (!name || !date) return;
    const winnerIds = [...$("winnerList").querySelectorAll("input:checked")].map(input => input.dataset.id);
    const winners = winnerIds.map(id => {
      const student = students.find(item => item.id === id);
      return { id, rollNumber: student.rollNumber, name: student.name };
    });
    const ref = editingGameId ? db.collection("games").doc(editingGameId) : db.collection("games").doc();
    const existing = await ref.get();
    await ref.set({
      name,
      date,
      position: $("gamePosition").value.trim(),
      remarks: $("gameRemarks").value.trim(),
      winnerIds,
      winners,
      createdAt: existing.exists ? existing.data().createdAt || firebase.firestore.FieldValue.serverTimestamp() : firebase.firestore.FieldValue.serverTimestamp(),
      updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
      savedBy: displayName(),
      updatedBy: displayName()
    }, { merge: true });
    $("gameDialog").close();
  });

  $("gamesList").addEventListener("click", event => {
    const editId = event.target.dataset.editGame;
    const deleteId = event.target.dataset.deleteGame;
    if (editId) openGameDialog(editId);
    if (deleteId) deleteGame(deleteId);
  });

  async function deleteGame(id) {
    const game = games.find(item => item.id === id);
    if (!game || !confirm(`Delete the game "${game.name}"?`)) return;
    await db.collection("games").doc(id).delete();
  }

  function renderGames() {
    const nameFilter = ($("gameNameFilter").value || "").trim().toLowerCase();
    const dateFilter = $("gameDateFilter").value;
    const visible = games.filter(game =>
      (!nameFilter || game.name.toLowerCase().includes(nameFilter)) &&
      (!dateFilter || game.date === dateFilter)
    );
    $("gamesList").innerHTML = visible.length ? visible.map(game => `
      <article class="record-card">
        <h3>${escapeHtml(game.name)} - ${escapeHtml(game.date)}</h3>
        <p>${game.winners?.length ? "Winners: " + game.winners.map(winner => escapeHtml(winner.rollNumber) + " - " + escapeHtml(winner.name)).join(", ") : "No winners recorded"}</p>
        ${game.position ? `<p>Position/rank: ${escapeHtml(game.position)}</p>` : ""}
        ${game.remarks ? `<p>Remarks: ${escapeHtml(game.remarks)}</p>` : ""}
        <div class="card-actions">
          <button class="secondary" data-edit-game="${escapeHtml(game.id)}">Edit</button>
          <button class="danger" data-delete-game="${escapeHtml(game.id)}">Delete</button>
        </div>
      </article>`).join("") : '<div class="record-card"><p>No games found.</p></div>';
  }

  $("exportJsonButton").addEventListener("click", exportJson);
  $("exportCsvButton").addEventListener("click", exportCsv);

  async function collectBackup() {
    const [studentsSnap, attendanceSnap, gamesSnap, winnersSnap] = await Promise.all([
      db.collection("students").get(),
      db.collection("attendance").get(),
      db.collection("games").get(),
      db.collection("winners").get()
    ]);
    return {
      format: "Udaynagar-Mandir-BalSabha-Backup",
      version: 1,
      exportedAt: new Date().toISOString(),
      students: studentsSnap.docs.map(doc => ({ id: doc.id, ...doc.data(), createdAt: null, updatedAt: null })),
      attendance: attendanceSnap.docs.map(doc => ({ id: doc.id, ...doc.data(), createdAt: null, updatedAt: null })),
      games: gamesSnap.docs.map(doc => ({ id: doc.id, ...doc.data(), createdAt: null, updatedAt: null })),
      winners: winnersSnap.docs.map(doc => ({ id: doc.id, ...doc.data(), createdAt: null, updatedAt: null }))
    };
  }

  function downloadFile(content, fileName, type) {
    const url = URL.createObjectURL(new Blob([content], { type }));
    const link = document.createElement("a");
    link.href = url;
    link.download = fileName;
    link.click();
    URL.revokeObjectURL(url);
  }

  async function exportJson() {
    const backup = await collectBackup();
    downloadFile(JSON.stringify(backup, null, 2), "balsabha-backup-" + today() + ".json", "application/json");
  }

  async function exportCsv() {
    const backup = await collectBackup();
    const rows = [["Collection", "Document ID", "Record JSON"]];
    ["students", "attendance", "games", "winners"].forEach(collection => {
      backup[collection].forEach(record => rows.push([collection, record.id, JSON.stringify(record)]));
    });
    const csv = rows.map(row => row.map(value => '"' + String(value).replace(/"/g, '""') + '"').join(",")).join("\n");
    downloadFile(csv, "balsabha-backup-" + today() + ".csv", "text/csv");
  }

  $("restoreButton").addEventListener("click", restoreBackup);
  async function restoreBackup() {
    const file = $("restoreFile").files[0];
    if (!file) return alert("Choose a JSON backup file.");
    let backup;
    try {
      backup = JSON.parse(await file.text());
    } catch {
      return alert("The selected file is not valid JSON.");
    }
    if (backup.format !== "Udaynagar-Mandir-BalSabha-Backup" || backup.version !== 1) {
      return alert("This backup format is not recognised.");
    }
    if (!Array.isArray(backup.students) || !Array.isArray(backup.attendance) || !Array.isArray(backup.games)) {
      return alert("The backup is missing required collections.");
    }
    if (!confirm("Restore and update matching records? Existing records not included will not be deleted.")) return;
    const batch = db.batch();
    [["students", backup.students], ["attendance", backup.attendance], ["games", backup.games], ["winners", backup.winners || []]].forEach(([collection, records]) => {
      records.forEach(record => {
        if (!record.id) return;
        const { id, createdAt, updatedAt, ...data } = record;
        batch.set(db.collection(collection).doc(id), {
          ...data,
          updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
          updatedBy: displayName()
        }, { merge: true });
      });
    });
    await batch.commit();
    alert("Backup validated and restored. Existing records were not deleted.");
  }

  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => navigator.serviceWorker.register("./sw.js").catch(() => {}));
  }
})();
