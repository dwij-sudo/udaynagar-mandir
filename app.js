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
  let attendanceSelection = new Set();
  let attendanceSnapshots = new Map();
  let attendanceLoading = false;
  let currentUser = null;
  let editingStudentId = null;
  let editingGameId = null;
  let pendingAttendancePdfDate = null;
  let attendanceLoadSequence = 0;
  const loadedCollections = new Set();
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
      if (name === "attendance") loadAttendanceDate($("attendanceDate").value).catch(error => reportError("Could not load attendance", error));
      if (name === "history") renderHistory();
      if (name === "games") renderGames();
    });
  });
  $("retryConnectionButton").addEventListener("click", () => {
    if (auth.currentUser) initializeSession(auth.currentUser);
  });

  $("loginForm").addEventListener("submit", async event => {
    event.preventDefault();
    $("loginError").textContent = "";
    try {
      await auth.signInWithEmailAndPassword($("loginEmail").value.trim(), $("loginPassword").value);
    } catch (error) {
      $("loginError").textContent = error.code === "auth/invalid-credential" ? "Incorrect email or password." : error.message;
    }
  });

  $("topLogoutButton").addEventListener("click", () => auth.signOut());

  let initializingUid = null;
  auth.onAuthStateChanged(async user => {
    if (!user) {
      currentUser = null;
      initializingUid = null;
      $("loginView").classList.remove("hidden");
      $("mainView").classList.add("hidden");
      unsubscribe.forEach(fn => fn());
      unsubscribe = [];
      loadedCollections.clear();
      $("syncStatus").textContent = "Signed out";
      return;
    }
    await initializeSession(user);
  });

  async function initializeSession(user) {
    if (initializingUid === user.uid) return;
    initializingUid = user.uid;
    $("loginError").textContent = "";
    $("retryConnectionButton").classList.add("hidden");
    $("syncStatus").textContent = "Verifying access...";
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
      $("attendanceDate").value = today();
      showView("dashboard");
      startListeners();
      seedStudents().catch(error => reportError("Could not initialize the student register", error));
      loadAttendanceDate(today()).catch(error => reportError("Could not load today's attendance", error));
    } catch (error) {
      initializingUid = null;
      if (error.code === "permission-denied") {
        await auth.signOut();
        $("loginError").textContent = "This account is not authorised to access this register.";
      } else {
        $("loginError").textContent = "Could not connect to the register. Your sign-in is saved; check your internet and retry.";
        $("retryConnectionButton").classList.remove("hidden");
        $("syncStatus").textContent = "Connection required";
        console.error("Session initialization failed", error);
      }
    }
  }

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
    unsubscribe.forEach(fn => fn());
    unsubscribe = [];
    loadedCollections.clear();
    $("syncStatus").textContent = "Connecting to shared register...";
    unsubscribe.push(db.collection("students").where("active", "==", true).orderBy("rollNumber").onSnapshot(snapshot => {
      students = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
      $("studentCount").textContent = students.length;
      renderStudents();
      renderAttendanceList();
      renderWinnerList();
      markCollectionLoaded("students", snapshot);
    }, handleSnapshotError));

    unsubscribe.push(db.collection("attendance").orderBy("date", "desc").onSnapshot(snapshot => {
      attendanceRecords = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
      const latest = attendanceRecords[0];
      $("latestDate").textContent = latest ? latest.date : "Not recorded";
      $("latestCount").textContent = latest ? latest.totalPresent : "—";
      renderHistory();
      markCollectionLoaded("attendance", snapshot);
    }, handleSnapshotError));

    unsubscribe.push(db.collection("games").orderBy("date", "desc").onSnapshot(snapshot => {
      games = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
      renderGames();
      markCollectionLoaded("games", snapshot);
    }, handleSnapshotError));
  }

  function markCollectionLoaded(name, snapshot) {
    if (snapshot.metadata.fromCache) {
      $("syncStatus").textContent = "Offline · showing cached register";
      return;
    }
    loadedCollections.add(name);
    $("syncStatus").textContent = loadedCollections.size === 3
      ? "Connected · live sync"
      : `Syncing shared data · ${loadedCollections.size}/3`;
  }

  function handleSnapshotError(error) {
    $("syncStatus").textContent = "Sync error";
    reportError("Live sync failed", error);
  }

  window.addEventListener("offline", () => { $("syncStatus").textContent = "Offline · changes will sync later"; });
  window.addEventListener("online", () => {
    if (auth.currentUser && initializingUid !== auth.currentUser.uid) initializeSession(auth.currentUser);
  });

  function reportError(action, error) {
    const message = error && error.message ? error.message : "Unexpected error";
    $("toast").textContent = `${action}: ${message}`;
    $("toast").classList.remove("hidden");
    window.clearTimeout(reportError.timeout);
    reportError.timeout = window.setTimeout(() => $("toast").classList.add("hidden"), 8000);
    console.error(action, error);
  }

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
  $("cancelStudentButton").addEventListener("click", () => $("studentDialog").close());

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
    $("saveStudentButton").disabled = true;
    try {
      const ref = db.collection("students").doc(id);
      const existing = editingStudentId ? await ref.get() : null;
      await ref.set({
        rollNumber,
        name,
        active: true,
        updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
        updatedBy: displayName(),
        createdAt: existing?.data()?.createdAt || firebase.firestore.FieldValue.serverTimestamp()
      }, { merge: true });
      $("studentDialog").close();
    } catch (error) {
      reportError("Could not save student", error);
    } finally {
      $("saveStudentButton").disabled = false;
    }
  });

  async function deleteStudent(id) {
    const student = students.find(item => item.id === id);
    if (!student || !confirm(`Delete ${student.name}? Previous attendance and game history will be preserved.`)) return;
    try {
      await db.collection("students").doc(id).set({
        active: false,
        updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
        updatedBy: displayName()
      }, { merge: true });
    } catch (error) {
      reportError("Could not delete student", error);
    }
  }

  $("attendanceDate").addEventListener("change", () => loadAttendanceDate($("attendanceDate").value).catch(error => reportError("Could not load attendance", error)));
  $("attendanceSearch").addEventListener("input", renderAttendanceList);

  async function loadAttendanceDate(date) {
    if (!date) return;
    const requestSequence = ++attendanceLoadSequence;
    attendanceLoading = true;
    setAttendanceControlsDisabled(true);
    $("attendanceStatus").textContent = "Loading saved attendance...";
    try {
      const doc = await db.collection("attendance").doc(date).get();
      if (requestSequence !== attendanceLoadSequence || $("attendanceDate").value !== date) return;
      attendanceSelection = new Set(doc.exists ? doc.data().studentIds || [] : []);
      const savedStudents = doc.exists ? doc.data().students || [] : [];
      attendanceSnapshots = new Map(savedStudents.map(student => [student.id, student]));
      $("attendanceStatus").textContent = doc.exists ? `Saved · ${doc.data().totalPresent} present` : "Not Recorded";
    } finally {
      if (requestSequence === attendanceLoadSequence) {
        attendanceLoading = false;
        setAttendanceControlsDisabled(false);
        renderAttendanceList();
        updatePresentTotal();
      }
    }
  }

  function setAttendanceControlsDisabled(disabled) {
    $("attendanceDate").disabled = disabled;
    $("selectAllButton").disabled = disabled;
    $("clearAllButton").disabled = disabled;
    $("saveAttendanceButton").disabled = disabled;
    $("attendanceList").querySelectorAll("input").forEach(input => { input.disabled = disabled; });
  }

  function renderAttendanceList() {
    const term = ($("attendanceSearch").value || "").trim().toLowerCase();
    const visible = students.filter(student =>
      student.name.toLowerCase().includes(term) || String(student.rollNumber).includes(term)
    );
    $("attendanceList").innerHTML = visible.map(student => `
      <label class="check-row">
        <input type="checkbox" data-id="${escapeHtml(student.id)}" ${attendanceSelection.has(student.id) ? "checked" : ""} ${attendanceLoading ? "disabled" : ""}>
        <span><b>${escapeHtml(student.rollNumber)}</b> - ${escapeHtml(student.name)}</span>
      </label>`).join("");
    $("attendanceList").querySelectorAll("input").forEach(input => input.addEventListener("change", () => {
      if (input.checked) attendanceSelection.add(input.dataset.id);
      else attendanceSelection.delete(input.dataset.id);
      updatePresentTotal();
    }));
  }

  $("selectAllButton").addEventListener("click", () => {
    students.forEach(student => attendanceSelection.add(student.id));
    renderAttendanceList();
    updatePresentTotal();
  });
  $("clearAllButton").addEventListener("click", () => {
    attendanceSelection.clear();
    renderAttendanceList();
    updatePresentTotal();
  });

  function updatePresentTotal() {
    const activePresent = students.filter(student => attendanceSelection.has(student.id)).length;
    $("presentTotal").textContent = `${attendanceSelection.size} present · ${Math.max(students.length - activePresent, 0)} absent`;
  }

  $("saveAttendanceButton").addEventListener("click", () => saveAttendance().catch(error => reportError("Could not save attendance", error)));
  async function saveAttendance() {
    const date = $("attendanceDate").value;
    if (!date) return alert("Select an attendance date.");
    if (attendanceLoading) return;
    attendanceLoading = true;
    setAttendanceControlsDisabled(true);
    const saveButton = $("saveAttendanceButton");
    saveButton.textContent = "Saving...";
    const selectedIds = [...attendanceSelection];
    const snapshots = selectedIds.map(id => {
      const currentStudent = students.find(item => item.id === id);
      const previousSnapshot = attendanceSnapshots.get(id);
      const student = previousSnapshot || currentStudent;
      return student ? { id, rollNumber: student.rollNumber, name: student.name } : null;
    }).filter(Boolean);
    try {
      const ref = db.collection("attendance").doc(date);
      const existing = await ref.get();
      await ref.set({
        date,
        dateId: date,
        studentIds: snapshots.map(item => item.id),
        students: snapshots,
        rollNumbers: snapshots.map(item => item.rollNumber),
        names: snapshots.map(item => item.name),
        totalPresent: snapshots.length,
        createdAt: existing.exists ? existing.data().createdAt || firebase.firestore.FieldValue.serverTimestamp() : firebase.firestore.FieldValue.serverTimestamp(),
        updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
        savedBy: existing.exists ? existing.data().savedBy || displayName() : displayName(),
        updatedBy: displayName()
      });
      attendanceSnapshots = new Map(snapshots.map(student => [student.id, student]));
      $("attendanceStatus").textContent = `Saved · ${snapshots.length} present`;
      pendingAttendancePdfDate = date;
      $("finishDayDialog").showModal();
    } finally {
      attendanceLoading = false;
      setAttendanceControlsDisabled(false);
      renderAttendanceList();
      saveButton.textContent = "Save & Finish Day";
    }
  }

  $("finishWithoutWinnerButton").addEventListener("click", async () => {
    $("finishDayDialog").close();
    const date = pendingAttendancePdfDate;
    pendingAttendancePdfDate = null;
    if (date) await generatePdf(date).catch(error => reportError("Could not create PDF", error));
  });
  $("addWinnerButton").addEventListener("click", () => {
    const date = pendingAttendancePdfDate;
    if (!date) return;
    $("finishDayDialog").close();
    openGameDialog(null, date);
  });

  async function generatePdf(date) {
    if (!date) throw new Error("Select an attendance date.");
    const docRef = await db.collection("attendance").doc(date).get();
    if (!docRef.exists) throw new Error("Save attendance for this date before generating a PDF.");
    const record = docRef.data();
    const gameSnapshot = await db.collection("games").where("date", "==", date).get();
    const datedGames = gameSnapshot.docs.map(doc => doc.data()).filter(game => game.winners?.length);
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
    pdf.text("No.", 14, y);
    pdf.text("Roll", 32, y);
    pdf.text("Student name", 58, y);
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
      pdf.text(String(student.rollNumber), 32, y);
      pdf.text(student.name, 58, y);
      y += 7;
    });
    if (y > 270) {
      pdf.addPage();
      y = 20;
    }
    y += 4;
    pdf.setFont("helvetica", "bold");
    pdf.text("Total present students: " + record.totalPresent, 14, y);
    y += 12;

    if (datedGames.length) {
      if (y > 260) {
        pdf.addPage();
        y = 20;
      }
      pdf.setFontSize(13);
      pdf.text("SABHA GAME WINNERS", 14, y);
      y += 8;
      pdf.setFontSize(10);
      datedGames.forEach(game => {
        if (y > 275) {
          pdf.addPage();
          y = 20;
        }
        pdf.setFont("helvetica", "bold");
        pdf.text(game.name, 14, y);
        y += 6;
        pdf.setFont("helvetica", "normal");
        game.winners.forEach(winner => {
          if (y > 280) {
            pdf.addPage();
            y = 20;
          }
          const label = `${winner.rollNumber} - ${winner.name}${game.position ? ` (${game.position})` : ""}`;
          pdf.text(label, 18, y);
          y += 6;
        });
        y += 3;
      });
    }

    const pageCount = pdf.getNumberOfPages();
    for (let page = 1; page <= pageCount; page++) {
      pdf.setPage(page);
      pdf.setFont("helvetica", "normal");
      pdf.setFontSize(8);
      pdf.text(`Udaynagar Mandir BalSabha · ${date} · ${page}/${pageCount}`, 105, 289, { align: "center" });
    }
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
    if (editId) editAttendance(editId).catch(error => reportError("Could not open attendance", error));
    if (pdfId) generatePdf(pdfId).catch(error => reportError("Could not create PDF", error));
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
  $("cancelGameButton").addEventListener("click", () => {
    $("gameDialog").close();
    if (pendingAttendancePdfDate) {
      pendingAttendancePdfDate = null;
      reportError("Game entry cancelled", new Error("Attendance is saved. You can download its PDF from Attendance History."));
    }
  });
  let winnerSelection = new Set();

  function openGameDialog(gameId, date) {
    editingGameId = gameId || null;
    const game = gameId ? games.find(item => item.id === gameId) : null;
    winnerSelection = new Set(game?.winnerIds || []);
    $("winnerSearch").value = "";
    $("gameDialogTitle").textContent = game ? "Edit Game" : "Add Game";
    $("gameName").value = game?.name || "";
    $("gameDate").value = date || game?.date || today();
    $("gamePosition").value = game?.position || "";
    $("gameRemarks").value = game?.remarks || "";
    renderWinnerList();
    $("gameDialog").showModal();
  }

  function renderWinnerList() {
    const term = ($("winnerSearch").value || "").trim().toLowerCase();
    const visible = students.filter(student => student.name.toLowerCase().includes(term) || String(student.rollNumber).includes(term));
    $("winnerList").innerHTML = visible.map(student => `
      <label class="check-row">
        <input type="checkbox" data-id="${escapeHtml(student.id)}" ${winnerSelection.has(student.id) ? "checked" : ""}>
        <span>${escapeHtml(student.rollNumber)} - ${escapeHtml(student.name)}</span>
      </label>`).join("");
    $("winnerList").querySelectorAll("input").forEach(input => input.addEventListener("change", () => {
      if (input.checked) winnerSelection.add(input.dataset.id);
      else winnerSelection.delete(input.dataset.id);
    }));
  }

  $("gameForm").addEventListener("submit", async event => {
    event.preventDefault();
    const name = $("gameName").value.trim();
    const date = $("gameDate").value;
    if (!name || !date) return;
    if (pendingAttendancePdfDate && winnerSelection.size === 0) {
      reportError("Add at least one winner", new Error("For this finish-day step, choose a winner or cancel and download attendance only."));
      return;
    }
    const saveButton = $("saveGameButton");
    saveButton.disabled = true;
    const winnerIds = [...winnerSelection];
    const winners = winnerIds.map(id => {
      const student = students.find(item => item.id === id);
      return student ? { id, rollNumber: student.rollNumber, name: student.name } : null;
    }).filter(Boolean);
    try {
      const ref = editingGameId ? db.collection("games").doc(editingGameId) : db.collection("games").doc();
      const existing = await ref.get();
      await ref.set({
        name,
        date,
        position: $("gamePosition").value.trim(),
        remarks: $("gameRemarks").value.trim(),
        winnerIds: winners.map(winner => winner.id),
        winners,
        createdAt: existing.exists ? existing.data().createdAt || firebase.firestore.FieldValue.serverTimestamp() : firebase.firestore.FieldValue.serverTimestamp(),
        updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
        savedBy: existing.exists ? existing.data().savedBy || displayName() : displayName(),
        updatedBy: displayName()
      }, { merge: true });
      $("gameDialog").close();
      const attendanceDate = pendingAttendancePdfDate;
      pendingAttendancePdfDate = null;
      if (attendanceDate) await generatePdf(attendanceDate);
    } catch (error) {
      reportError("Could not save game", error);
    } finally {
      saveButton.disabled = false;
    }
  });

  $("gamesList").addEventListener("click", event => {
    const editId = event.target.dataset.editGame;
    const deleteId = event.target.dataset.deleteGame;
    if (editId) openGameDialog(editId);
    if (deleteId) deleteGame(deleteId).catch(error => reportError("Could not delete game", error));
  });

  async function deleteGame(id) {
    const game = games.find(item => item.id === id);
    if (!game || !confirm(`Delete the game "${game.name}"?`)) return;
    try {
      await db.collection("games").doc(id).delete();
    } catch (error) {
      reportError("Could not delete game", error);
    }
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

  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => navigator.serviceWorker.register("./sw.js")
      .catch(error => reportError("Offline install could not be enabled", error)));
  }
})();
