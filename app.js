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
  const firestoreDocumentsUrl = `https://firestore.googleapis.com/v1/projects/${firebaseConfig.projectId}/databases/(default)/documents`;

  const ATTENDANCE_RANKING_MIN_SESSIONS = 10;
  const ATTENDANCE_RANKING_LIMIT = 3;

  let allStudents = [];
  let students = [];
  let attendanceRecords = [];
  let games = [];
  let attendanceSelection = new Set();
  let attendanceRoster = new Map();
  let attendanceLoading = false;
  let attendanceLoadFailed = false;
  let attendanceDirty = false;
  let attendanceExists = false;
  let attendanceLegacyReadOnly = false;
  let legacyAttendanceCounts = null;
  let attendanceRevision = 0;
  let attendanceCreatedAt = null;
  let attendanceUpdatedAt = null;
  let attendanceDateLoaded = "";
  let currentUser = null;
  let editingStudentId = null;
  let winnerSelection = new Set();
  let gameDrafts = [];
  let pendingGameUpdates = new Map();
  let pendingGameDeletes = new Set();
  let editingGameId = null;
  let editingGameDraftId = null;
  let gameDraftSequence = 0;
  let gameSaving = false;
  let dataReady = false;
  let lastFirestoreRecoveryAt = 0;
  const loadedCollections = new Set();
  let unsubscribe = [];

  const $ = id => document.getElementById(id);
  const today = () => {
    const date = new Date();
    date.setMinutes(date.getMinutes() - date.getTimezoneOffset());
    return date.toISOString().slice(0, 10);
  };
  const escapeHtml = value => String(value ?? "").replace(/[&<>"']/g, character => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;"
  })[character]);
  function showFieldError(fieldId, messageId, message) {
    $(fieldId).setAttribute("aria-invalid", "true");
    $(messageId).textContent = message;
  }
  function clearFieldError(fieldId, messageId) {
    $(fieldId).removeAttribute("aria-invalid");
    $(messageId).textContent = "";
  }
  function focusFirstInvalid(fieldIds) {
    const field = $(fieldIds[0]);
    if (field) field.focus();
  }
  function isValidCalendarDate(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const date = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
  }
  const displayName = () => currentUser?.displayName ||
    (currentUser?.email === "hiren@login.com" ? "Hiren Jatakiya" : "Dwij Malaviya");
  const timestampValue = value => value && typeof value.toDate === "function" ? value.toDate() : value;
  const timestampMillis = value => {
    const date = timestampValue(value);
    if (!date) return null;
    const parsed = date instanceof Date ? date : new Date(date);
    return Number.isNaN(parsed.getTime()) ? null : parsed.getTime();
  };

  function decodeFirestoreValue(value) {
    if (!value || typeof value !== "object") return value;
    if ("stringValue" in value) return value.stringValue;
    if ("booleanValue" in value) return value.booleanValue;
    if ("integerValue" in value) return Number(value.integerValue);
    if ("doubleValue" in value) return value.doubleValue;
    if ("timestampValue" in value) return new Date(value.timestampValue);
    if ("nullValue" in value) return null;
    if ("arrayValue" in value) return (value.arrayValue.values || []).map(decodeFirestoreValue);
    if ("mapValue" in value) return decodeFirestoreFields(value.mapValue.fields || {});
    if ("referenceValue" in value) return value.referenceValue;
    if ("bytesValue" in value) return value.bytesValue;
    if ("geoPointValue" in value) return { latitude: value.geoPointValue.latitude, longitude: value.geoPointValue.longitude };
    return undefined;
  }

  function decodeFirestoreFields(fields) {
    return Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, decodeFirestoreValue(value)]));
  }

  async function firestoreRequest(path, options = {}, notFoundIsNull = false) {
    const user = auth.currentUser;
    if (!user) throw new Error("Sign in is required to read register data.");
    const token = await user.getIdToken();
    const endpoint = `${firestoreDocumentsUrl}${path.startsWith(":") ? "" : "/"}${path}`;
    const response = await fetch(endpoint, {
      ...options,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(options.headers || {})
      }
    });
    const payload = await response.json();
    if (response.status === 404 && notFoundIsNull) return null;
    if (!response.ok) throw new Error(payload.error?.message || `Firestore request failed (${response.status}).`);
    return payload;
  }

  async function getFirestoreDocument(collection, id) {
    const document = await firestoreRequest(`${collection}/${encodeURIComponent(id)}`, {}, true);
    return document ? { id, ...decodeFirestoreFields(document.fields || {}) } : null;
  }

  async function queryFirestoreCollection(collection) {
    const result = await firestoreRequest(":runQuery", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ structuredQuery: { from: [{ collectionId: collection }] } })
    });
    return (result || []).filter(item => item.document).map(item => {
      const document = item.document;
      return {
        id: document.name.split("/").pop(),
        ...decodeFirestoreFields(document.fields || {})
      };
    });
  }

  function recoverFirestoreClient(error) {
    const message = error?.message || String(error);
    if (!message.includes("INTERNAL ASSERTION FAILED")) return false;
    let previousRecovery = lastFirestoreRecoveryAt;
    try {
      previousRecovery = Number(sessionStorage.getItem("firestore-assertion-recovery") || previousRecovery);
    } catch (storageError) {
      console.warn("Could not read the Firestore recovery guard", storageError);
    }
    if (Date.now() - previousRecovery < 60000) return false;
    lastFirestoreRecoveryAt = Date.now();
    try {
      sessionStorage.setItem("firestore-assertion-recovery", String(lastFirestoreRecoveryAt));
    } catch (storageError) {
      console.warn("Could not save the Firestore recovery guard", storageError);
    }
    window.location.reload();
    return true;
  }

  function reportError(action, error) {
    if (recoverFirestoreClient(error)) return;
    const message = error?.message || "Unexpected error";
    $("toast").textContent = `${action}: ${message}`;
    $("toast").classList.remove("hidden");
    $("toast").classList.add("error-toast");
    window.clearTimeout(reportError.timeout);
    reportError.timeout = window.setTimeout(() => $("toast").classList.add("hidden"), 9000);
    console.error(action, error);
  }

  function showView(name) {
    if (gameSaving && name !== "games") {
      reportInfo("Wait for game records to finish saving.");
      return;
    }
    if (name !== "games" && isGameChangesDirty() && !confirm("Discard unsaved game record changes?")) return;
    if (name !== "games" && isGameChangesDirty()) clearGameChanges();
    document.querySelectorAll(".view-page").forEach(page => page.classList.add("hidden"));
    const page = $(name === "dashboard" ? "dashboard" : `${name}Page`);
    if (page) page.classList.remove("hidden");
    $("sessionSwitcher").classList.toggle("hidden", name !== "dashboard");
    document.querySelectorAll("[data-nav]").forEach(button => {
      button.classList.toggle("active", button.dataset.nav === name);
    });
    window.scrollTo({ top: 0, behavior: "smooth" });
    if (name === "attendance" && !attendanceDirty && attendanceDateLoaded !== $("attendanceDate").value) {
      loadAttendanceDate($("attendanceDate").value).catch(error => reportError("Could not load attendance", error));
    }
    if (name === "games") renderGameRecords();
  }

  document.querySelectorAll("[data-nav]").forEach(button => {
    button.addEventListener("click", event => {
      event.preventDefault();
      showView(button.dataset.nav);
    });
  });

  $("homeTakeAttendance").addEventListener("click", () => {
    const date = $("overviewDateSelect").value || today();
    if (attendanceDirty && date !== $("attendanceDate").value && !confirm("Discard the unsaved attendance changes?")) return;
    if (date !== $("attendanceDate").value) {
      attendanceDirty = false;
      attendanceDateLoaded = "";
    }
    $("attendanceDate").value = date;
    showView("attendance");
  });
  $("homeAddGame").addEventListener("click", () => {
    const date = $("overviewDateSelect").value || today();
    showView("games");
    if ($("gamesPage").classList.contains("hidden")) return;
    $("gameDateFilter").value = date;
    openGameDialog(date);
  });
  $("overviewDateSelect").addEventListener("change", renderDashboard);
  $("overviewAttendanceTab").addEventListener("click", () => selectOverviewTab("attendance"));
  $("overviewWinnersTab").addEventListener("click", () => selectOverviewTab("games"));
  $("overviewAttendancePdf").addEventListener("click", () => {
    generatePdf($("overviewDateSelect").value)
      .catch(error => reportError("Could not create attendance PDF", error));
  });
  $("overviewWinnersPdf").addEventListener("click", () => {
    generateGamePdf($("overviewDateSelect").value)
      .catch(error => reportError("Could not create game winners PDF", error));
  });
  $("addGameButton").addEventListener("click", () => openGameDialog($("gameDateFilter").value || today()));
  $("gameDateFilter").addEventListener("change", renderAddedGames);
  $("saveGameRecordsButton").addEventListener("click", () => {
    saveGameRecords().catch(error => reportError("Could not save game records", error));
  });
  function setLoginPending(pending, message = "", buttonLabel = "Please wait…") {
    const button = $("loginSubmitButton");
    button.disabled = pending;
    button.textContent = pending ? buttonLabel : "Sign In";
    button.classList.toggle("is-loading", pending);
    $("loginStatus").textContent = message;
  }

  $("retryConnectionButton").addEventListener("click", () => window.location.reload());
  $("loginForm").addEventListener("submit", async event => {
    event.preventDefault();
    if (!authReady) return;
    $("loginError").textContent = "";
    $("retryConnectionButton").classList.add("hidden");
    $("loginEmail").removeAttribute("aria-invalid");
    $("loginPassword").removeAttribute("aria-invalid");
    const email = $("loginEmail").value.trim();
    const password = $("loginPassword").value;
    const emailMissing = !email;
    const emailInvalid = !emailMissing && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
    const passwordMissing = !password;
    if (emailMissing || emailInvalid || passwordMissing) {
      if (emailMissing || emailInvalid) $("loginEmail").setAttribute("aria-invalid", "true");
      if (passwordMissing) $("loginPassword").setAttribute("aria-invalid", "true");
      let validationMessage = "Enter your password.";
      if (emailMissing && passwordMissing) {
        validationMessage = "Enter your email and password to sign in.";
      } else if (emailMissing) {
        validationMessage = "Enter your email address.";
      } else if (emailInvalid) {
        validationMessage = passwordMissing
          ? "Enter a valid email address and your password."
          : "Enter a valid email address.";
      }
      $("loginError").textContent = validationMessage;
      focusFirstInvalid([emailMissing || emailInvalid ? "loginEmail" : "loginPassword"]);
      return;
    }
    setLoginPending(true, "Signing in to your account…", "Signing in…");
    try {
      await auth.signInWithEmailAndPassword(email, password);
    } catch (error) {
      $("loginError").textContent = error.code === "auth/invalid-credential"
        ? "Incorrect email or password."
        : error.code === "auth/network-request-failed"
          ? "Could not connect. Check your internet and try again."
          : error.message;
      setLoginPending(false);
    }
  });
  $("loginEmail").addEventListener("input", () => {
    $("loginEmail").removeAttribute("aria-invalid");
    $("loginError").textContent = "";
  });
  $("loginPassword").addEventListener("input", () => {
    $("loginPassword").removeAttribute("aria-invalid");
    $("loginError").textContent = "";
  });
  $("topLogoutButton").addEventListener("click", () => {
    if (gameSaving) {
      reportInfo("Wait for game records to finish saving.");
      return;
    }
    if (isGameChangesDirty() && !confirm("Discard unsaved game record changes and sign out?")) return;
    clearGameChanges();
    auth.signOut();
  });

  let initializingUid = null;
  let authReady = false;
  setLoginPending(true, "Preparing secure sign-in…", "Preparing…");

  async function initializeAuthentication() {
    try {
      await auth.setPersistence(firebase.auth.Auth.Persistence.NONE);
      await auth.signOut();
      auth.onAuthStateChanged(async user => {
        authReady = true;
        if (!user) {
          clearGameChanges();
          currentUser = null;
          initializingUid = null;
          dataReady = false;
          loadedCollections.clear();
          $("loginView").classList.remove("hidden");
          $("mainView").classList.add("hidden");
          setLoginPending(false);
          unsubscribe.forEach(stop => stop());
          unsubscribe = [];
          $("syncStatus").textContent = "Signed out";
          $("syncStatus").classList.add("inactive");
          return;
        }
        await initializeSession(user);
      });
    } catch (error) {
      $("loginError").textContent = "Could not prepare secure sign-in. Check your internet and retry.";
      $("retryConnectionButton").classList.remove("hidden");
      setLoginPending(false);
      console.error("Authentication initialization failed", error);
    }
  }

  initializeAuthentication();

  async function initializeSession(user) {
    if (initializingUid === user.uid) return;
    initializingUid = user.uid;
    $("loginError").textContent = "";
    setLoginPending(true, "Checking access to the shared register…", "Checking access…");
    $("retryConnectionButton").classList.add("hidden");
    $("syncStatus").textContent = "Verifying access…";
    $("syncStatus").classList.add("inactive");
    try {
      const allowed = await getFirestoreDocument("authorisedUsers", user.uid);
      if (!allowed) {
        await auth.signOut();
        $("loginError").textContent = "This account is not authorised.";
        setLoginPending(false);
        return;
      }
      currentUser = user;
      $("userName").textContent = displayName();
      $("attendanceDate").value = today();
      $("gameDateFilter").value = today();
      $("overviewDateSelect").value = today();
      $("loginView").classList.add("hidden");
      $("mainView").classList.remove("hidden");
      setLoginPending(false);
      showView("dashboard");
      startListeners();
      seedStudents().catch(error => reportError("Could not initialize the student register", error));
    } catch (error) {
      if (recoverFirestoreClient(error)) return;
      initializingUid = null;
      if (error.code === "permission-denied") {
        await auth.signOut();
        $("loginError").textContent = "This account is not authorised to access this register.";
        setLoginPending(false);
      } else {
        $("loginError").textContent = "Could not connect to the register. Check your internet and retry.";
        $("retryConnectionButton").classList.remove("hidden");
        $("syncStatus").textContent = "Connection required";
        $("syncStatus").classList.add("inactive");
        setLoginPending(false);
        console.error("Session initialization failed", error);
      }
    }
  }

  async function seedStudents() {
    const marker = await getFirestoreDocument("meta", "initialSeed");
    if (marker) return;
    const existing = await queryFirestoreCollection("students");
    const rolls = new Set(existing.map(student => Number(student.rollNumber)));
    const existingIds = new Set(existing.map(student => student.id));
    await db.runTransaction(async transaction => {
      const markerRef = db.collection("meta").doc("initialSeed");
      const currentMarker = await transaction.get(markerRef);
      if (currentMarker.exists) return;
      INITIAL_STUDENTS.forEach((name, index) => {
        const rollNumber = index + 1;
        if (rolls.has(rollNumber)) return;
        const suggestedId = String(rollNumber).padStart(3, "0");
        const id = existingIds.has(suggestedId) ? db.collection("students").doc().id : suggestedId;
        transaction.set(db.collection("students").doc(id), {
          rollNumber,
          name,
          active: true,
          createdAt: firebase.firestore.FieldValue.serverTimestamp(),
          updatedAt: firebase.firestore.FieldValue.serverTimestamp()
        });
      });
      transaction.set(markerRef, {
        seeded: true,
        seededAt: firebase.firestore.FieldValue.serverTimestamp()
      });
    });
  }

  function startListeners() {
    unsubscribe.forEach(stop => stop());
    unsubscribe = [];
    loadedCollections.clear();
    dataReady = false;
    $("syncStatus").textContent = "Connecting…";
    $("syncStatus").classList.add("inactive");
    const options = { includeMetadataChanges: true };

    unsubscribe.push(db.collection("students").orderBy("rollNumber").onSnapshot(options, snapshot => {
      if (snapshot.metadata.fromCache) {
        $("syncStatus").textContent = "Waiting…";
        return;
      }
      allStudents = snapshot.docs.map(document => ({ id: document.id, ...document.data() }));
      students = allStudents.filter(student => student.active !== false);
      renderStudents();
      if (!attendanceDirty && !attendanceExists) {
        attendanceRoster = new Map(students.map(student => [student.id, studentSnapshot(student)]));
        renderAttendanceList();
        updatePresentTotal();
      }
      renderWinnerList();
      markCollectionLoaded("students");
    }, handleSnapshotError));

    unsubscribe.push(db.collection("attendance").orderBy("date", "desc").onSnapshot(options, snapshot => {
      if (snapshot.metadata.fromCache) return;
      const selectedDate = $("attendanceDate").value;
      const selectedRecordChanged = selectedDate && snapshot.docChanges()
        .some(change => change.doc.id === selectedDate);
      attendanceRecords = snapshot.docs.map(document => ({ id: document.id, ...document.data() }));
      renderHistory();
      renderDashboard();
      markCollectionLoaded("attendance");
      if (selectedRecordChanged && attendanceDateLoaded === selectedDate && !attendanceDirty && !attendanceLoading) {
        loadAttendanceDate(selectedDate)
          .catch(error => reportError("Could not refresh attendance after a shared update", error));
      }
    }, handleSnapshotError));

    unsubscribe.push(db.collection("games").orderBy("date", "desc").onSnapshot(options, snapshot => {
      if (snapshot.metadata.fromCache) return;
      games = snapshot.docs.map(document => ({ id: document.id, ...document.data() }));
      renderGameRecords();
      renderDashboard();
      markCollectionLoaded("games");
    }, handleSnapshotError));
  }

  function markCollectionLoaded(name) {
    loadedCollections.add(name);
    if (loadedCollections.size === 3) {
      dataReady = true;
      $("syncStatus").textContent = "Active";
      $("syncStatus").classList.remove("inactive");
      renderDashboard();
      try {
        sessionStorage.removeItem("firestore-assertion-recovery");
      } catch (error) {
        console.warn("Could not clear the Firestore recovery guard", error);
      }
      if (!attendanceDateLoaded) {
        loadAttendanceDate($("attendanceDate").value || today())
          .catch(error => reportError("Could not load attendance", error));
      }
    } else {
      $("syncStatus").textContent = "Loading…";
    }
    $("saveAttendanceButton").disabled = !dataReady || attendanceLoading;
    $("exportBackupButton").disabled = !dataReady;
    renderGameRecords();
  }

  function handleSnapshotError(error) {
    dataReady = false;
    $("syncStatus").textContent = "Connection error";
    $("syncStatus").classList.add("inactive");
    $("saveAttendanceButton").disabled = true;
    $("exportBackupButton").disabled = true;
    $("saveGameRecordsButton").disabled = true;
    renderDashboard();
    reportError("Live data could not be refreshed", error);
  }

  window.addEventListener("offline", () => {
    dataReady = false;
    $("syncStatus").textContent = "Offline · changes cannot be saved";
    $("syncStatus").classList.add("inactive");
    $("saveAttendanceButton").disabled = true;
    $("exportBackupButton").disabled = true;
    $("saveGameRecordsButton").disabled = true;
    renderDashboard();
  });
  window.addEventListener("online", () => {
    if (auth.currentUser) window.location.reload();
  });
  window.addEventListener("beforeunload", event => {
    if (!isGameChangesDirty()) return;
    event.preventDefault();
    event.returnValue = "";
  });
  window.addEventListener("unhandledrejection", event => {
    if (recoverFirestoreClient(event.reason)) event.preventDefault();
  });
  window.addEventListener("error", event => {
    if (recoverFirestoreClient(event.error || event.message)) event.preventDefault();
  });

  function studentSnapshot(student) {
    return { id: student.id, rollNumber: student.rollNumber, name: student.name };
  }

  function renderDashboard() {
    renderSessionOptions();
    const date = $("overviewDateSelect").value || today();
    const record = attendanceRecords.find(item => item.date === date);
    const datedGames = games.filter(game => game.date === date);
    const total = record?.totalStudents ?? record?.attendance?.length ?? students.length;
    const present = record?.totalPresent ?? record?.students?.length ??
      record?.attendance?.filter(student => student.status === "present").length ?? 0;
    const absent = !record
      ? students.length
      : record.totalAbsent ?? (Array.isArray(record.attendance) ? Math.max(0, total - present) : null);
    const winnerCount = datedGames.reduce((count, game) => count + (game.winners?.length || 0), 0);
    $("overviewSummaryDate").textContent = formatSessionDate(date);
    $("overviewPresent").textContent = String(present);
    $("overviewUnmarked").textContent = absent === null ? "—" : String(absent);
    $("overviewWinners").textContent = String(winnerCount);
    $("overviewAttendanceCount").textContent = record
      ? `${present} / ${total} present`
      : `${students.length} students ready`;
    $("overviewWinnerCount").textContent = winnerCount
      ? `${winnerCount} winner${winnerCount === 1 ? "" : "s"} logged`
      : "No winners logged";
    $("overviewAttendancePdf").disabled = !record || !dataReady;
    $("overviewWinnersPdf").disabled = !datedGames.length || !dataReady;
    renderOverviewRecords(record, datedGames);
    renderAttendanceLeaderboards();
  }

  function getPresentStudentIds(record) {
    if (Array.isArray(record.attendance)) {
      return new Set(record.attendance
        .filter(student => student && student.status === "present" && typeof student.id === "string")
        .map(student => student.id));
    }
    const presentIds = new Set((Array.isArray(record.studentIds) ? record.studentIds : [])
      .filter(id => typeof id === "string"));
    const presentRollNumbers = new Set((Array.isArray(record.rollNumbers) ? record.rollNumbers : [])
      .map(Number).filter(rollNumber => Number.isSafeInteger(rollNumber) && rollNumber > 0));
    (Array.isArray(record.students) ? record.students : []).forEach(student => {
      if (typeof student === "string") {
        presentIds.add(student);
      } else if (student) {
        if (typeof student.id === "string") presentIds.add(student.id);
        const rollNumber = Number(student.rollNumber);
        if (Number.isSafeInteger(rollNumber) && rollNumber > 0) presentRollNumbers.add(rollNumber);
      }
    });
    allStudents.forEach(student => {
      if (presentRollNumbers.has(Number(student.rollNumber))) presentIds.add(student.id);
    });
    return presentIds;
  }

  function getAttendanceRanking() {
    const sessions = new Map();
    attendanceRecords.forEach(record => {
      const date = record.date || record.id;
      if (isValidCalendarDate(date)) sessions.set(date, getPresentStudentIds(record));
    });

    const currentDate = $("attendanceDate").value;
    const livePreview = attendanceDirty &&
      !attendanceLegacyReadOnly &&
      !attendanceLoading &&
      !attendanceLoadFailed &&
      attendanceDateLoaded === currentDate &&
      isValidCalendarDate(currentDate);
    const savedSessionCount = sessions.size;
    if (livePreview) {
      sessions.set(currentDate, new Set([...attendanceSelection].filter(id => attendanceRoster.has(id))));
    }

    const totalSessions = sessions.size;
    const rankedStudents = totalSessions ? allStudents.map(student => {
      let sessionsPresent = 0;
      sessions.forEach(presentIds => {
        if (presentIds.has(student.id)) sessionsPresent++;
      });
      return {
        ...student,
        sessionsPresent,
        rate: sessionsPresent / totalSessions * 100
      };
    }).sort((left, right) =>
      right.rate - left.rate ||
      right.sessionsPresent - left.sessionsPresent ||
      Number(left.rollNumber) - Number(right.rollNumber)
    ) : [];

    let rank = 0;
    let previousRate = null;
    rankedStudents.forEach((student, index) => {
      if (student.rate !== previousRate) rank = index + 1;
      student.rank = rank;
      previousRate = student.rate;
    });
    return {
      students: rankedStudents,
      savedSessionCount,
      totalSessions,
      livePreview,
      currentDate
    };
  }

  function renderAttendanceLeaderboards() {
    const ranking = getAttendanceRanking();
    const { students: rankedStudents, savedSessionCount, totalSessions, livePreview, currentDate } = ranking;
    const sessionCount = `${totalSessions} session${totalSessions === 1 ? "" : "s"}`;
    const rankingsReady = savedSessionCount >= ATTENDANCE_RANKING_MIN_SESSIONS;
    const status = rankingsReady
      ? `Top ${ATTENDANCE_RANKING_LIMIT} by attendance rate across ${sessionCount}${livePreview ? ` · live preview for ${formatSessionDate(currentDate)} (unsaved)` : ""}.`
      : `Top ${ATTENDANCE_RANKING_LIMIT} unlock after ${ATTENDANCE_RANKING_MIN_SESSIONS} saved Sabha sessions · ${savedSessionCount}/${ATTENDANCE_RANKING_MIN_SESSIONS} recorded.`;
    $("overviewAttendanceRankingStatus").textContent = status;
    $("studentsAttendanceRankingStatus").textContent = status;

    const overviewList = $("overviewAttendanceRanking");
    const topStudents = rankingsReady ? rankedStudents.slice(0, ATTENDANCE_RANKING_LIMIT) : [];
    overviewList.innerHTML = topStudents.length ? topStudents.map(student => `
      <div class="attendance-ranking-row" role="listitem">
        <span class="attendance-rank">${student.rank}</span>
        <div>
          <strong class="attendance-ranking-name">${escapeHtml(student.name || "Unknown student")}</strong>
          <small class="attendance-ranking-detail">Roll ${escapeHtml(student.rollNumber ?? "—")} · ${student.sessionsPresent} of ${totalSessions} sessions${student.active === false ? " · archived" : ""}</small>
        </div>
        <strong class="attendance-ranking-rate">${student.rate.toFixed(1)}%</strong>
      </div>`).join("") : `<p class="attendance-ranking-empty">Attendance leaders will appear here after ${ATTENDANCE_RANKING_MIN_SESSIONS} saved sessions.</p>`;

    $("studentsAttendanceRanking").innerHTML = topStudents.length ? topStudents.map(student => `
      <tr>
        <td class="rank-cell">${student.rank}</td>
        <td>${escapeHtml(student.name || "Unknown student")}${student.active === false ? ' <small class="muted">(archived)</small>' : ""}<br><small class="muted">Roll ${escapeHtml(student.rollNumber ?? "—")}</small></td>
        <td>${student.sessionsPresent} / ${totalSessions}</td>
        <td class="rate-cell">${student.rate.toFixed(1)}%</td>
      </tr>`).join("") : `<tr><td colspan="4" class="attendance-ranking-empty">Top ${ATTENDANCE_RANKING_LIMIT} leaders appear after ${ATTENDANCE_RANKING_MIN_SESSIONS} saved sessions.</td></tr>`;
  }

  function renderSessionOptions() {
    const select = $("overviewDateSelect");
    const selected = select.value || today();
    const dates = new Set([today(), selected, ...attendanceRecords.map(record => record.date), ...games.map(game => game.date)]);
    const sortedDates = [...dates].filter(Boolean).sort((left, right) => String(right).localeCompare(String(left)));
    select.innerHTML = sortedDates.map(date => `<option value="${escapeHtml(date)}">${escapeHtml(sessionLabel(date))}</option>`).join("");
    select.value = dates.has(selected) ? selected : today();
  }

  function sessionLabel(date) {
    const [year, month, day] = date.split("-").map(Number);
    const localDate = new Date(year, month - 1, day, 12);
    const displayDate = localDate.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
    return `Bal Sabha — ${displayDate}`;
  }

  function formatSessionDate(date) {
    const [year, month, day] = date.split("-").map(Number);
    return new Date(year, month - 1, day, 12).toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
      year: "numeric"
    });
  }

  function renderOverviewRecords(record, datedGames) {
    const attendancePanel = $("overviewAttendanceRoster");
    if (!record) {
      attendancePanel.innerHTML = '<p class="empty-cell">No attendance has been saved for this Sabha yet.</p>';
    } else {
      const roster = Array.isArray(record.attendance)
        ? record.attendance
        : (record.students || []).map(student => ({ ...student, status: "present" }));
      const legacyNote = Array.isArray(record.attendance)
        ? ""
        : '<p class="muted legacy-note">This older record contains present students only.</p>';
      attendancePanel.innerHTML = `${legacyNote}${roster.length ? roster.map(student => `
        <div class="overview-row">
          <div><strong>${escapeHtml(student.name || "Unknown student")}</strong><small>Roll ${escapeHtml(student.rollNumber ?? "—")}</small></div>
          <span class="status-pill ${student.status === "present" ? "active" : "neutral"}">${student.status === "present" ? "Present" : "Absent"}</span>
        </div>`).join("") : '<p class="empty-cell">No saved student details are available for this date.</p>'}`;
    }

    $("overviewWinnersRoster").innerHTML = datedGames.length ? datedGames.map(game => `
      <article class="overview-game">
        <h3>${escapeHtml(game.name || "Game")}</h3>
        ${(game.winners || []).map(winner => `
          <div class="overview-row winner-row">
            <div><strong>${escapeHtml(winner.name || "Unknown student")}</strong><small>Roll ${escapeHtml(winner.rollNumber ?? "—")}</small></div>
            ${game.position ? `<span class="status-pill winner-pill">${escapeHtml(game.position)}</span>` : ""}
          </div>`).join("") || '<p class="muted">No winners recorded.</p>'}
        ${game.remarks ? `<p class="overview-game-remarks">${escapeHtml(game.remarks)}</p>` : ""}
      </article>`).join("") : '<p class="empty-cell">No game winners have been saved for this Sabha.</p>';
  }

  function selectOverviewTab(tab) {
    const attendanceSelected = tab === "attendance";
    $("overviewAttendanceTab").classList.toggle("active", attendanceSelected);
    $("overviewAttendanceTab").setAttribute("aria-selected", String(attendanceSelected));
    $("overviewWinnersTab").classList.toggle("active", !attendanceSelected);
    $("overviewWinnersTab").setAttribute("aria-selected", String(!attendanceSelected));
    $("overviewAttendancePanel").classList.toggle("hidden", !attendanceSelected);
    $("overviewAttendancePanel").hidden = !attendanceSelected;
    $("overviewWinnersPanel").classList.toggle("hidden", attendanceSelected);
    $("overviewWinnersPanel").hidden = attendanceSelected;
  }

  function renderStudents() {
    const term = $("studentSearch").value.trim().toLowerCase();
    const showArchived = $("showArchivedStudents").checked;
    const visible = allStudents.filter(student =>
      (showArchived || student.active !== false) &&
      (String(student.rollNumber).includes(term) || student.name.toLowerCase().includes(term))
    );
    $("studentsTotal").textContent = `${students.length} active student${students.length === 1 ? "" : "s"}`;
    $("studentRows").innerHTML = visible.map(student => `
      <tr class="${student.active === false ? "archived-row" : ""}">
        <td>${escapeHtml(student.rollNumber)}</td>
        <td>${escapeHtml(student.name)}</td>
        <td><span class="status-pill ${student.active === false ? "archived" : "active"}">${student.active === false ? "Archived" : "Active"}</span></td>
        <td><div class="row-actions">
          <button class="secondary" data-edit-student="${escapeHtml(student.id)}" type="button">Edit</button>
          <button class="secondary" data-toggle-student="${escapeHtml(student.id)}" type="button">${student.active === false ? "Restore" : "Archive"}</button>
        </div></td>
      </tr>`).join("");
    if (!visible.length) {
      $("studentRows").innerHTML = '<tr><td colspan="4" class="empty-cell">No students match this search.</td></tr>';
    }
    renderAttendanceLeaderboards();
  }

  $("studentSearch").addEventListener("input", renderStudents);
  $("showArchivedStudents").addEventListener("change", renderStudents);
  $("addStudentButton").addEventListener("click", () => openStudentDialog());
  $("cancelStudentButton").addEventListener("click", () => $("studentDialog").close());
  $("studentRows").addEventListener("click", event => {
    const button = event.target.closest("button");
    if (!button) return;
    if (button.dataset.editStudent) openStudentDialog(button.dataset.editStudent);
    if (button.dataset.toggleStudent) toggleStudent(button.dataset.toggleStudent)
      .catch(error => reportError("Could not update student", error));
  });

  function openStudentDialog(studentId) {
    editingStudentId = studentId || null;
    const student = studentId ? allStudents.find(item => item.id === studentId) : null;
    $("studentDialogTitle").textContent = student ? "Edit student" : "Add student";
    $("studentRoll").value = student ? student.rollNumber : nextRollNumber();
    $("studentName").value = student ? student.name : "";
    clearFieldError("studentRoll", "studentRollError");
    clearFieldError("studentName", "studentNameError");
    $("studentDialog").showModal();
  }

  function nextRollNumber() {
    const used = new Set(allStudents.map(student => Number(student.rollNumber)));
    let rollNumber = 1;
    while (used.has(rollNumber)) rollNumber++;
    return rollNumber;
  }

  $("studentForm").addEventListener("submit", async event => {
    event.preventDefault();
    clearFieldError("studentRoll", "studentRollError");
    clearFieldError("studentName", "studentNameError");
    const rollValue = $("studentRoll").value.trim();
    const rollNumber = Number(rollValue);
    const name = $("studentName").value.trim();
    const invalidFields = [];
    if (!rollValue) {
      showFieldError("studentRoll", "studentRollError", "Enter a roll number.");
      invalidFields.push("studentRoll");
    } else if (!/^\d+$/.test(rollValue) || !Number.isSafeInteger(rollNumber) || rollNumber < 1) {
      showFieldError("studentRoll", "studentRollError", "Use a whole number greater than 0.");
      invalidFields.push("studentRoll");
    }
    if (!name) {
      showFieldError("studentName", "studentNameError", "Enter a student name.");
      invalidFields.push("studentName");
    }
    if (invalidFields.length) {
      focusFirstInvalid(invalidFields);
      return;
    }
    const duplicate = allStudents.find(student =>
      Number(student.rollNumber) === rollNumber && student.id !== editingStudentId
    );
    if (duplicate) {
      showFieldError("studentRoll", "studentRollError", "That roll number is already assigned.");
      $("studentRoll").focus();
      return;
    }
    if (!dataReady) {
      reportError("Student was not saved", new Error("Wait for the shared register to connect, then retry."));
      return;
    }
    $("saveStudentButton").disabled = true;
    try {
      const student = editingStudentId ? allStudents.find(item => item.id === editingStudentId) : null;
      const id = editingStudentId || db.collection("students").doc().id;
      await db.collection("students").doc(id).set({
        rollNumber,
        name,
        active: student ? student.active !== false : true,
        updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
        updatedBy: displayName(),
        createdAt: student?.createdAt || firebase.firestore.FieldValue.serverTimestamp()
      }, { merge: true });
      $("studentDialog").close();
    } catch (error) {
      reportError("Could not save student", error);
    } finally {
      $("saveStudentButton").disabled = false;
    }
  });
  $("studentRoll").addEventListener("input", () => clearFieldError("studentRoll", "studentRollError"));
  $("studentName").addEventListener("input", () => clearFieldError("studentName", "studentNameError"));

  async function toggleStudent(id) {
    const student = allStudents.find(item => item.id === id);
    if (!student) return;
    const restore = student.active === false;
    if (restore && allStudents.some(item => item.id !== id && Number(item.rollNumber) === Number(student.rollNumber))) {
      throw new Error("This roll number is already assigned to another student.");
    }
    const action = restore ? "restore" : "archive";
    if (!confirm(`${action === "archive" ? "Archive" : "Restore"} ${student.name}? Historical attendance will be preserved.`)) return;
    await db.collection("students").doc(id).set({
      active: restore,
      updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
      updatedBy: displayName()
    }, { merge: true });
  }

  $("attendanceDate").addEventListener("change", () => {
    const nextDate = $("attendanceDate").value;
    clearFieldError("attendanceDate", "attendanceDateError");
    if (!isValidCalendarDate(nextDate)) {
      showFieldError("attendanceDate", "attendanceDateError", "Choose a valid attendance date.");
      return;
    }
    if (attendanceDirty && !confirm("Discard the unsaved attendance changes?")) {
      $("attendanceDate").value = attendanceDateLoaded || today();
      return;
    }
    loadAttendanceDate(nextDate).catch(error => reportError("Could not load attendance", error));
  });
  $("retryAttendanceLoadButton").addEventListener("click", () => {
    loadAttendanceDate($("attendanceDate").value)
      .catch(error => reportError("Could not load attendance", error));
  });
  $("attendanceSearch").addEventListener("input", renderAttendanceList);

  async function loadAttendanceDate(date) {
    if (!isValidCalendarDate(date)) return;
    const requestDate = date;
    attendanceLoading = true;
    attendanceLoadFailed = true;
    setAttendanceControlsDisabled(true);
    $("attendanceStatus").textContent = "Checking saved attendance…";
    $("retryAttendanceLoadButton").classList.add("hidden");
    attendanceRoster.clear();
    attendanceSelection.clear();
    attendanceExists = false;
    attendanceLegacyReadOnly = false;
    legacyAttendanceCounts = null;
    renderAttendanceList();
    updatePresentTotal();
    try {
      const record = await getFirestoreDocument("attendance", requestDate);
      if ($("attendanceDate").value !== requestDate) return;
      attendanceExists = Boolean(record);
      attendanceLegacyReadOnly = Boolean(record && !Array.isArray(record.attendance));
      legacyAttendanceCounts = attendanceLegacyReadOnly ? {
        present: record.totalPresent ?? record.students?.length ?? null,
        absent: record.totalAbsent ?? null,
        total: record.totalStudents ?? null
      } : null;
      attendanceRevision = Number(record?.revision || 0);
      attendanceCreatedAt = record?.createdAt || null;
      attendanceUpdatedAt = record?.updatedAt || null;
      attendanceDateLoaded = requestDate;
      attendanceLoadFailed = false;
      attendanceDirty = false;
      if (record) {
        const storedRoster = Array.isArray(record.attendance) ? record.attendance : null;
        if (storedRoster) {
          attendanceRoster = new Map(storedRoster.map(student => [student.id, {
            id: student.id,
            rollNumber: student.rollNumber,
            name: student.name,
            status: student.status
          }]));
          attendanceSelection = new Set(storedRoster
            .filter(student => student.status === "present")
            .map(student => student.id));
        } else {
          const presentStudents = record.students || [];
          const presentIds = new Set(record.studentIds || presentStudents.map(student => student.id));
          const knownPresent = presentStudents.length
            ? presentStudents
            : students.filter(student => presentIds.has(student.id));
          attendanceRoster = new Map(knownPresent.map(student => [student.id, {
            ...studentSnapshot(student),
            status: "present"
          }]));
          attendanceSelection = presentIds;
        }
        $("attendanceStatus").textContent = record.attendance
          ? `Saved record · revision ${attendanceRevision} · edit and save to update`
          : "Legacy record · absent student snapshots were not saved, so this record is read-only.";
      } else {
        attendanceLegacyReadOnly = false;
        legacyAttendanceCounts = null;
        attendanceRoster = new Map(students.map(student => [student.id, {
          ...studentSnapshot(student),
          status: "absent"
        }]));
        attendanceSelection = new Set();
        $("attendanceStatus").textContent = "New date · unchecked students will be marked absent.";
      }
      renderAttendanceList();
      updatePresentTotal();
      $("saveAttendanceButton").textContent = attendanceLegacyReadOnly
        ? "Legacy record · read only"
        : record ? "Save Changes" : "Save Attendance";
    } catch (error) {
      $("attendanceStatus").textContent = "Could not load this date. Retry before marking or saving attendance.";
      $("retryAttendanceLoadButton").classList.remove("hidden");
      throw error;
    } finally {
      attendanceLoading = false;
      setAttendanceControlsDisabled(false);
      renderAttendanceLeaderboards();
    }
  }

  function setAttendanceControlsDisabled(disabled) {
    $("attendanceDate").disabled = disabled;
    $("selectAllButton").disabled = disabled || attendanceLegacyReadOnly;
    $("clearAllButton").disabled = disabled || attendanceLegacyReadOnly;
    $("saveAttendanceButton").disabled = disabled || !dataReady || attendanceLoadFailed || attendanceLegacyReadOnly;
    $("attendanceList").querySelectorAll("input").forEach(input => {
      input.disabled = disabled || attendanceLegacyReadOnly;
    });
  }

  function renderAttendanceList() {
    const term = $("attendanceSearch").value.trim().toLowerCase();
    const visible = [...attendanceRoster.values()].filter(student =>
      student.name.toLowerCase().includes(term) || String(student.rollNumber).includes(term)
    );
    $("attendanceList").innerHTML = visible.map(student => `
      <label class="check-row">
        <input type="checkbox" data-id="${escapeHtml(student.id)}" ${attendanceSelection.has(student.id) ? "checked" : ""} ${attendanceLoading || attendanceLegacyReadOnly ? "disabled" : ""}>
        <span><b>${escapeHtml(student.rollNumber)}</b> · ${escapeHtml(student.name)}${students.some(active => active.id === student.id) ? "" : ' <small class="muted">(archived)</small>'}</span>
      </label>`).join("");
    if (!visible.length) {
      $("attendanceList").innerHTML = '<p class="empty-cell">No students match this search.</p>';
    }
    $("attendanceList").querySelectorAll("input").forEach(input => input.addEventListener("change", () => {
      if (input.checked) attendanceSelection.add(input.dataset.id);
      else attendanceSelection.delete(input.dataset.id);
      attendanceDirty = true;
      updatePresentTotal();
    }));
  }

  $("selectAllButton").addEventListener("click", () => {
    if (attendanceLegacyReadOnly) return;
    attendanceRoster.forEach(student => attendanceSelection.add(student.id));
    attendanceDirty = true;
    renderAttendanceList();
    updatePresentTotal();
  });
  $("clearAllButton").addEventListener("click", () => {
    if (attendanceLegacyReadOnly) return;
    attendanceSelection.clear();
    attendanceDirty = true;
    renderAttendanceList();
    updatePresentTotal();
  });

  function updatePresentTotal() {
    if (attendanceLegacyReadOnly) {
      $("presentTotal").textContent = `${legacyAttendanceCounts?.present ?? attendanceSelection.size} present · ${legacyAttendanceCounts?.absent ?? "—"} absent · ${legacyAttendanceCounts?.total ?? "—"} total`;
      renderAttendanceLeaderboards();
      return;
    }
    const total = attendanceRoster.size;
    const present = [...attendanceSelection].filter(id => attendanceRoster.has(id)).length;
    $("presentTotal").textContent = `${present} present · ${total - present} absent · ${total} total`;
    renderAttendanceLeaderboards();
  }

  $("saveAttendanceButton").addEventListener("click", () => {
    saveAttendance().catch(error => reportError("Attendance was not saved", error));
  });

  async function saveAttendance() {
    const date = $("attendanceDate").value;
    if (!isValidCalendarDate(date)) {
      showFieldError("attendanceDate", "attendanceDateError", "Choose a valid attendance date.");
      $("attendanceDate").focus();
      return;
    }
    if (attendanceLegacyReadOnly) throw new Error("This older record cannot be edited safely because it has no absent-student snapshot.");
    if (!dataReady || attendanceLoading || attendanceLoadFailed || attendanceDateLoaded !== date) {
      throw new Error("Wait for the selected date to load from the server, then retry.");
    }
    attendanceLoading = true;
    setAttendanceControlsDisabled(true);
    const button = $("saveAttendanceButton");
    button.textContent = "Saving…";
    const roster = [...attendanceRoster.values()].map(student => ({
      id: student.id,
      rollNumber: student.rollNumber,
      name: student.name,
      status: attendanceSelection.has(student.id) ? "present" : "absent"
    }));
    const presentStudents = roster.filter(student => student.status === "present");
    const expectedExists = attendanceExists;
    const expectedRevision = attendanceRevision;
    const expectedUpdatedAt = timestampMillis(attendanceUpdatedAt);
    const previousCreatedAt = attendanceCreatedAt;
    const ref = db.collection("attendance").doc(date);
    try {
      const revision = await db.runTransaction(async transaction => {
        const snapshot = await transaction.get(ref);
        const existing = snapshot.exists ? snapshot.data() : null;
        const actualRevision = Number(existing?.revision || 0);
        const actualUpdatedAt = timestampMillis(existing?.updatedAt);
        const timestampChanged = (expectedUpdatedAt === null) !== (actualUpdatedAt === null) ||
          (expectedUpdatedAt !== null && actualUpdatedAt !== null && expectedUpdatedAt !== actualUpdatedAt);
        if (snapshot.exists !== expectedExists || actualRevision !== expectedRevision || timestampChanged) {
          const conflict = new Error("Another user changed this date after you loaded it. Reload the record before saving again.");
          conflict.code = "attendance-conflict";
          throw conflict;
        }
        const nextRevision = actualRevision + 1;
        transaction.set(ref, {
          date,
          dateId: date,
          attendance: roster,
          students: presentStudents.map(({ id, rollNumber, name }) => ({ id, rollNumber, name })),
          studentIds: presentStudents.map(student => student.id),
          rollNumbers: presentStudents.map(student => student.rollNumber),
          names: presentStudents.map(student => student.name),
          totalStudents: roster.length,
          totalPresent: presentStudents.length,
          totalAbsent: roster.length - presentStudents.length,
          revision: nextRevision,
          createdAt: existing?.createdAt || firebase.firestore.FieldValue.serverTimestamp(),
          updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
          savedBy: existing?.savedBy || displayName(),
          updatedBy: displayName()
        });
        return nextRevision;
      });
      attendanceExists = true;
      attendanceLegacyReadOnly = false;
      legacyAttendanceCounts = null;
      attendanceRevision = revision;
      attendanceCreatedAt = previousCreatedAt || new Date();
      attendanceDateLoaded = date;
      attendanceDirty = false;
      const now = new Date();
      attendanceUpdatedAt = now;
      const committedRecord = {
        id: date,
        date,
        attendance: roster,
        students: presentStudents.map(({ id, rollNumber, name }) => ({ id, rollNumber, name })),
        studentIds: presentStudents.map(student => student.id),
        totalStudents: roster.length,
        totalPresent: presentStudents.length,
        totalAbsent: roster.length - presentStudents.length,
        revision,
        createdAt: attendanceCreatedAt,
        updatedAt: now,
        savedBy: displayName(),
        updatedBy: displayName()
      };
      attendanceRecords = [committedRecord, ...attendanceRecords.filter(record => record.id !== date)]
        .sort((left, right) => String(right.date).localeCompare(String(left.date)));
      renderDashboard();
      renderHistory();
      $("attendanceStatus").textContent = `Saved to Firestore · revision ${revision}`;
      reportInfo("Attendance saved. Its attendance-only PDF is available from the saved record.");
    } finally {
      attendanceLoading = false;
      setAttendanceControlsDisabled(false);
      renderAttendanceList();
      button.textContent = attendanceExists ? "Save Changes" : "Save Attendance";
      renderAttendanceLeaderboards();
    }
  }

  $("historySearch").addEventListener("input", renderHistory);
  $("historyList").addEventListener("click", event => {
    const button = event.target.closest("button");
    if (!button) return;
    const date = button.dataset.recordDate;
    if (!date) return;
    if (button.dataset.action === "view") showAttendanceDetails(date);
    if (button.dataset.action === "edit") {
      $("attendanceDate").value = date;
      attendanceDirty = false;
      loadAttendanceDate(date)
        .then(() => showView("attendance"))
        .catch(error => reportError("Could not open attendance", error));
    }
    if (button.dataset.action === "pdf") generatePdf(date).catch(error => reportError("Could not create PDF", error));
  });

  function renderHistory() {
    const filter = $("historySearch").value;
    const visible = attendanceRecords.filter(record => !filter || record.date === filter);
    $("historyList").innerHTML = visible.length ? visible.map(record => {
      const total = record.totalStudents ?? record.attendance?.length;
      const absent = record.totalAbsent ?? (Number.isFinite(total) ? total - Number(record.totalPresent || 0) : null);
      return `
        <article class="record-card">
          <div class="record-summary">
            <div>
              <h3>${escapeHtml(record.date)}</h3>
              <p>${escapeHtml(record.totalPresent ?? record.students?.length ?? "—")} present · ${escapeHtml(absent ?? "—")} absent · ${escapeHtml(total ?? "—")} total</p>
            </div>
          </div>
          <p>Saved by ${escapeHtml(record.updatedBy || record.savedBy || "Unknown")} · revision ${escapeHtml(record.revision || 0)}</p>
          <div class="card-actions">
            <button class="secondary" data-action="view" data-record-date="${escapeHtml(record.date)}" type="button">View</button>
            <button class="secondary" data-action="edit" data-record-date="${escapeHtml(record.date)}" type="button">Edit</button>
            <button class="primary" data-action="pdf" data-record-date="${escapeHtml(record.date)}" type="button">Download PDF</button>
          </div>
        </article>`;
    }).join("") : '<p class="empty-cell">No attendance records found for this date.</p>';
  }

  function showAttendanceDetails(date) {
    const record = attendanceRecords.find(item => item.date === date);
    if (!record) return;
    $("detailsTitle").textContent = `Attendance · ${record.date}`;
    let roster = record.attendance;
    let legacyMessage = "";
    if (!Array.isArray(roster)) {
      roster = (record.students || []).map(student => ({ ...student, status: "present" }));
      legacyMessage = '<p class="muted">This older record contains present students only; absent student names were not saved.</p>';
    }
    const rows = roster.map(student => `
      <tr>
        <td>${escapeHtml(student.rollNumber)}</td>
        <td>${escapeHtml(student.name)}</td>
        <td><span class="status-pill ${student.status === "present" ? "active" : "neutral"}">${student.status === "present" ? "Present" : "Absent"}</span></td>
      </tr>`).join("");
    $("detailsBody").innerHTML = `
      ${legacyMessage}
      <p><b>${escapeHtml(record.totalPresent ?? record.students?.length ?? "—")} present</b> · ${escapeHtml(record.totalAbsent ?? "—")} absent · ${escapeHtml(record.totalStudents ?? record.attendance?.length ?? "—")} total</p>
      <div class="table-wrap details-table"><table><thead><tr><th>Roll</th><th>Student</th><th>Status</th></tr></thead><tbody>${rows}</tbody></table></div>`;
    $("detailsDialog").showModal();
  }
  $("closeDetailsButton").addEventListener("click", () => $("detailsDialog").close());

  function renderWinnerList() {
    const term = $("winnerSearch").value.trim().toLowerCase();
    const visible = allStudents.filter(student =>
      (student.active !== false || winnerSelection.has(student.id)) &&
      (student.name.toLowerCase().includes(term) || String(student.rollNumber).includes(term))
    );
    $("winnerList").innerHTML = visible.map(student => `
      <label class="check-row">
        <input type="checkbox" data-id="${escapeHtml(student.id)}" ${winnerSelection.has(student.id) ? "checked" : ""}>
        <span>${escapeHtml(student.rollNumber)} · ${escapeHtml(student.name)}${student.active === false ? ' <small class="muted">(archived)</small>' : ""}</span>
      </label>`).join("");
    if (!visible.length) $("winnerList").innerHTML = '<p class="empty-cell">No students match this search.</p>';
    $("winnerList").querySelectorAll("input").forEach(input => input.addEventListener("change", () => {
      if (input.checked) winnerSelection.add(input.dataset.id);
      else winnerSelection.delete(input.dataset.id);
      if (winnerSelection.size) clearFieldError("winnerList", "gameWinnersError");
    }));
  }

  function openGameDialog(date, game = null, source = "") {
    editingGameId = source === "saved" ? game.id : null;
    editingGameDraftId = source === "draft" ? game.draftId : null;
    $("gameForm").reset();
    clearFieldError("gameName", "gameNameError");
    clearFieldError("gameDate", "gameDateError");
    clearFieldError("winnerList", "gameWinnersError");
    $("gameDate").value = game?.date || date || today();
    $("gameName").value = game?.name || "";
    $("gamePosition").value = game?.position || "";
    $("gameRemarks").value = game?.remarks || "";
    $("winnerSearch").value = "";
    const winnerIds = game?.winnerIds?.length ? game.winnerIds : game?.winners?.map(winner => winner.id) || [];
    winnerSelection = new Set(winnerIds);
    $("gameDialogTitle").textContent = game ? "Edit game record" : "Add game";
    $("saveGameButton").textContent = game ? "Save Game Changes" : "+ Add Game";
    renderWinnerList();
    $("gameDialog").showModal();
  }

  $("winnerSearch").addEventListener("input", renderWinnerList);
  $("cancelGameButton").addEventListener("click", () => $("gameDialog").close());
  $("gameForm").addEventListener("submit", event => {
    event.preventDefault();
    clearFieldError("gameName", "gameNameError");
    clearFieldError("gameDate", "gameDateError");
    clearFieldError("winnerList", "gameWinnersError");
    const name = $("gameName").value.trim();
    const date = $("gameDate").value;
    const invalidFields = [];
    if (!name) {
      showFieldError("gameName", "gameNameError", "Enter a game name.");
      invalidFields.push("gameName");
    }
    if (!isValidCalendarDate(date)) {
      showFieldError("gameDate", "gameDateError", date ? "Enter a valid game date." : "Choose a game date.");
      invalidFields.push("gameDate");
    }
    if (!winnerSelection.size) {
      showFieldError("winnerList", "gameWinnersError", "Select at least one winner.");
      invalidFields.push("winnerSearch");
    }
    if (invalidFields.length) {
      focusFirstInvalid(invalidFields);
      return;
    }
    try {
      addGameToList();
    } catch (error) {
      reportError("Game was not added", error);
    }
  });
  $("gameName").addEventListener("input", () => clearFieldError("gameName", "gameNameError"));
  $("gameDate").addEventListener("change", () => clearFieldError("gameDate", "gameDateError"));

  function addGameToList() {
    const name = $("gameName").value.trim();
    const date = $("gameDate").value;
    if (!name || !date) throw new Error("Enter a game name.");
    if (!winnerSelection.size) throw new Error("Select at least one winner.");
    if (!dataReady) throw new Error("Wait for the shared register to connect, then retry.");
    const winners = [...winnerSelection].map(id => {
      const student = allStudents.find(item => item.id === id);
      return student ? studentSnapshot(student) : null;
    }).filter(Boolean);
    if (!winners.length) throw new Error("The selected winner is no longer in the student register.");
    const payload = {
      name,
      date,
      position: $("gamePosition").value.trim(),
      remarks: $("gameRemarks").value.trim(),
      winnerIds: winners.map(winner => winner.id),
      winners
    };
    if (editingGameDraftId) {
      gameDrafts = gameDrafts.map(draft => draft.draftId === editingGameDraftId ? { ...payload, draftId: draft.draftId } : draft);
    } else if (editingGameId) {
      pendingGameUpdates.set(editingGameId, payload);
    } else {
      gameDraftSequence++;
      gameDrafts.push({ ...payload, draftId: `draft-${Date.now()}-${gameDraftSequence}` });
    }
    editingGameId = null;
    editingGameDraftId = null;
    $("gameDialog").close();
    renderGameRecords();
    reportInfo("Game added to the list. Save Game Records to sync it with both users.");
  }

  function isGameChangesDirty() {
    return gameDrafts.length > 0 || pendingGameUpdates.size > 0 || pendingGameDeletes.size > 0;
  }

  function clearGameChanges() {
    gameDrafts = [];
    pendingGameUpdates.clear();
    pendingGameDeletes.clear();
    renderGameRecords();
  }

  function gameEntryMarkup(game, source, pending = false) {
    const winnerNames = (game.winners || []).map(winner => escapeHtml(winner.name || "Unknown student")).join(", ");
    const detailLines = [
      game.position ? `Position: ${escapeHtml(game.position)}` : "",
      game.remarks ? `Remarks: ${escapeHtml(game.remarks)}` : ""
    ].filter(Boolean);
    const identity = source === "draft"
      ? `data-draft-id="${escapeHtml(game.draftId)}"`
      : `data-game-id="${escapeHtml(game.id)}"`;
    return `
      <article class="game-entry ${pending ? "pending" : ""}">
        <div class="game-entry-heading">
          <div>
            <h4>${escapeHtml(game.name || "Game")}</h4>
            <p>${source === "draft" ? `${escapeHtml(game.date)} · Not saved` : winnerNames || "No winners recorded"}</p>
            ${source === "draft" ? `<p>${winnerNames || "No winners selected"}</p>` : ""}
          </div>
          <div class="game-entry-actions">
            <button class="secondary" data-game-action="edit" data-game-source="${source}" ${identity} ${gameSaving ? "disabled" : ""} type="button">Edit</button>
            <button class="danger" data-game-action="delete" data-game-source="${source}" ${identity} ${gameSaving ? "disabled" : ""} type="button">${source === "draft" ? "Remove" : "Delete"}</button>
          </div>
        </div>
        ${detailLines.length ? `<p class="game-entry-details">${detailLines.join(" · ")}</p>` : ""}
        ${source === "saved" && pending ? '<p class="game-entry-details">Edited · not saved yet</p>' : ""}
      </article>`;
  }

  function renderAddedGames() {
    const list = $("addedGamesList");
    const sortedDrafts = [...gameDrafts].sort((left, right) => String(right.date).localeCompare(String(left.date)));
    $("addedGamesHint").textContent = sortedDrafts.length
      ? `${sortedDrafts.length} game${sortedDrafts.length === 1 ? "" : "s"} waiting to be saved.`
      : "Games you add appear here until saved.";
    list.innerHTML = sortedDrafts.length
      ? `<div class="game-entry-list">${sortedDrafts.map(game => gameEntryMarkup(game, "draft", true)).join("")}</div>`
      : '<p class="empty-cell">No games added yet. Choose + Add Game to start a separate game record.</p>';
  }

  function renderGameHistory() {
    const grouped = new Map();
    games.forEach(game => {
      if (pendingGameDeletes.has(game.id)) return;
      const visibleGame = pendingGameUpdates.get(game.id) ? { ...game, ...pendingGameUpdates.get(game.id) } : game;
      if (!grouped.has(visibleGame.date)) grouped.set(visibleGame.date, []);
      grouped.get(visibleGame.date).push({ ...visibleGame, id: game.id, hasPendingEdit: pendingGameUpdates.has(game.id) });
    });
    const dates = [...grouped.keys()].sort((left, right) => String(right).localeCompare(String(left)));
    $("gameHistoryList").innerHTML = dates.length ? dates.map(date => {
      const dateGames = grouped.get(date).sort((left, right) => String(left.name).localeCompare(String(right.name)));
      return `
        <article class="game-date-card">
          <div class="section-heading">
            <div><h3>${escapeHtml(date)}</h3><p>${dateGames.length} game${dateGames.length === 1 ? "" : "s"}</p></div>
            <button class="secondary" data-game-action="pdf" data-game-date="${escapeHtml(date)}" ${gameSaving ? "disabled" : ""} type="button">Download PDF</button>
          </div>
          <div class="game-entry-list">
            ${dateGames.map(game => gameEntryMarkup(game, "saved", game.hasPendingEdit)).join("")}
          </div>
        </article>`;
    }).join("") : '<p class="empty-cell">No saved game records yet.</p>';
  }

  function renderGameRecords() {
    if (!$("addedGamesList")) return;
    renderAddedGames();
    renderGameHistory();
    $("addGameButton").disabled = gameSaving;
    $("gameDateFilter").disabled = gameSaving;
    const pendingCount = gameDrafts.length + pendingGameUpdates.size + pendingGameDeletes.size;
    $("gameSaveStatus").textContent = pendingCount
      ? `${pendingCount} unsaved change${pendingCount === 1 ? "" : "s"} · save to share with both users.`
      : "No unsaved game changes.";
    $("saveGameRecordsButton").disabled = !dataReady || gameSaving || pendingCount === 0;
  }

  $("addedGamesList").addEventListener("click", event => {
    const button = event.target.closest("button[data-game-action]");
    if (!button) return;
    const draft = gameDrafts.find(item => item.draftId === button.dataset.draftId);
    if (!draft) return;
    if (button.dataset.gameAction === "edit") openGameDialog(draft.date, draft, "draft");
    if (button.dataset.gameAction === "delete") {
      if (!confirm(`Remove "${draft.name}" from the unsaved game list?`)) return;
      gameDrafts = gameDrafts.filter(item => item.draftId !== draft.draftId);
      renderGameRecords();
    }
  });

  $("gameHistoryList").addEventListener("click", event => {
    const button = event.target.closest("button[data-game-action]");
    if (!button) return;
    if (button.dataset.gameAction === "pdf") {
      generateGamePdf(button.dataset.gameDate).catch(error => reportError("Could not create game winners PDF", error));
      return;
    }
    const game = games.find(item => item.id === button.dataset.gameId);
    if (!game) return;
    const visibleGame = pendingGameUpdates.has(game.id) ? { ...game, ...pendingGameUpdates.get(game.id) } : game;
    if (button.dataset.gameAction === "edit") openGameDialog(visibleGame.date, visibleGame, "saved");
    if (button.dataset.gameAction === "delete") {
      if (!confirm(`Delete the "${visibleGame.name}" game record? This will be applied when you save game records.`)) return;
      pendingGameDeletes.add(game.id);
      pendingGameUpdates.delete(game.id);
      renderGameRecords();
    }
  });

  async function saveGameRecords() {
    if (!dataReady) throw new Error("Wait for the shared register to connect, then retry.");
    if (!isGameChangesDirty()) return;
    const operationCount = gameDrafts.length + pendingGameUpdates.size + pendingGameDeletes.size;
    if (operationCount > 500) throw new Error("Save at most 500 game changes at a time.");
    gameSaving = true;
    renderGameRecords();
    try {
      const batch = db.batch();
      const now = new Date();
      const newGames = [];
      for (const draft of gameDrafts) {
        const ref = db.collection("games").doc();
        const payload = {
          name: draft.name,
          date: draft.date,
          position: draft.position || "",
          remarks: draft.remarks || "",
          winnerIds: draft.winnerIds,
          winners: draft.winners,
          createdAt: firebase.firestore.FieldValue.serverTimestamp(),
          updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
          savedBy: displayName(),
          updatedBy: displayName()
        };
        batch.set(ref, payload);
        newGames.push({ id: ref.id, ...draft, createdAt: now, updatedAt: now, savedBy: displayName(), updatedBy: displayName() });
      }
      for (const [id, update] of pendingGameUpdates) {
          batch.update(db.collection("games").doc(id), {
          ...update,
          updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
          updatedBy: displayName()
          });
      }
      pendingGameDeletes.forEach(id => batch.delete(db.collection("games").doc(id)));
      await batch.commit();
      const deleted = pendingGameDeletes;
      const updates = pendingGameUpdates;
      games = games
        .filter(game => !deleted.has(game.id))
        .map(game => updates.has(game.id) ? { ...game, ...updates.get(game.id), updatedAt: now, updatedBy: displayName() } : game)
        .concat(newGames)
        .sort((left, right) => String(right.date).localeCompare(String(left.date)));
      gameDrafts = [];
      pendingGameUpdates = new Map();
      pendingGameDeletes = new Set();
      renderGameRecords();
      reportInfo("Game records saved and shared successfully.");
    } finally {
      gameSaving = false;
      renderGameRecords();
    }
  }

  const pdfColors = {
    primary: [151, 51, 17],
    primaryDark: [118, 38, 14],
    soft: [255, 235, 229],
    pageTint: [255, 248, 246],
    border: [239, 210, 202],
    text: [36, 25, 22],
    muted: [118, 93, 86],
    white: [255, 255, 255]
  };

  function drawPdfReportHeader(pdf, title, date) {
    pdf.setFillColor(...pdfColors.pageTint);
    pdf.rect(0, 0, 210, 36, "F");
    pdf.setFillColor(...pdfColors.primary);
    pdf.rect(0, 0, 3, 36, "F");
    pdf.roundedRect(16, 9, 19, 19, 3, 3, "F");
    pdf.setTextColor(...pdfColors.white);
    pdf.setFont("helvetica", "bold");
    pdf.setFontSize(11);
    pdf.text("UM", 25.5, 20.8, { align: "center" });
    pdf.setTextColor(...pdfColors.text);
    pdf.setFontSize(13);
    pdf.text("Udaynagar Mandir BalSabha", 42, 16);
    pdf.setFont("helvetica", "normal");
    pdf.setFontSize(8);
    pdf.setTextColor(...pdfColors.muted);
    pdf.text("SABHA PORTAL  |  WEEKLY RECORDS", 42, 22);
    pdf.setFont("helvetica", "bold");
    pdf.setFontSize(19);
    pdf.setTextColor(...pdfColors.text);
    pdf.text(title, 16, 49);
    pdf.setFont("helvetica", "normal");
    pdf.setFontSize(9);
    pdf.setTextColor(...pdfColors.muted);
    pdf.text(`SABHA DATE  ${date}`, 16, 57);
  }

  function drawPdfSummaryCards(pdf, metrics, y = 67) {
    const left = 16;
    const gap = 5;
    const width = (178 - gap * (metrics.length - 1)) / metrics.length;
    for (const [index, metric] of metrics.entries()) {
      const x = left + index * (width + gap);
      pdf.setFillColor(...pdfColors.white);
      pdf.setDrawColor(...pdfColors.border);
      pdf.roundedRect(x, y, width, 22, 2, 2, "FD");
      pdf.setFont("helvetica", "normal");
      pdf.setFontSize(8);
      pdf.setTextColor(...pdfColors.muted);
      pdf.text(metric.label, x + 4, y + 7);
      pdf.setFont("helvetica", "bold");
      pdf.setFontSize(12);
      pdf.setTextColor(...pdfColors.primaryDark);
      pdf.text(String(metric.value), x + 4, y + 16);
    }
  }

  function drawPdfFooter(pdf, date) {
    const pageCount = pdf.getNumberOfPages();
    for (let page = 1; page <= pageCount; page++) {
      pdf.setPage(page);
      pdf.setDrawColor(...pdfColors.border);
      pdf.line(16, 282, 194, 282);
      pdf.setFont("helvetica", "normal");
      pdf.setFontSize(7);
      pdf.setTextColor(...pdfColors.muted);
      pdf.text(`UDAYNAGAR MANDIR BALSABHA  |  ${date}`, 16, 288);
      pdf.text(`PAGE ${page} OF ${pageCount}`, 194, 288, { align: "right" });
    }
  }

  function drawAttendancePdfTableHeader(pdf, y) {
    pdf.setFillColor(...pdfColors.primary);
    pdf.roundedRect(16, y, 178, 9, 1.5, 1.5, "F");
    pdf.setFont("helvetica", "bold");
    pdf.setFontSize(8);
    pdf.setTextColor(...pdfColors.white);
    pdf.text("NO.", 20, y + 6);
    pdf.text("ROLL", 39, y + 6);
    pdf.text("STUDENT NAME", 60, y + 6);
  }

  async function generatePdf(date) {
    const record = await getFirestoreDocument("attendance", date);
    if (!record) throw new Error("No saved attendance exists for this date.");
    const roster = Array.isArray(record.attendance) ? record.attendance : null;
    const presentStudents = roster
      ? roster.filter(student => student.status === "present")
      : record.students || [];
    const totalStudents = record.totalStudents ?? roster?.length ?? null;
    const totalPresent = record.totalPresent ?? presentStudents.length;
    const totalAbsent = record.totalAbsent ?? (Number.isFinite(totalStudents) ? totalStudents - totalPresent : null);
    const { jsPDF } = window.jspdf;
    const pdf = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
    const reportDate = record.date || date;
    const drawPageHeading = () => {
      drawPdfReportHeader(pdf, "Attendance report", reportDate);
      drawPdfSummaryCards(pdf, [
        { label: "TOTAL STUDENTS", value: totalStudents ?? "Not available" },
        { label: "PRESENT", value: totalPresent },
        { label: "ABSENT", value: totalAbsent ?? "Not available" }
      ]);
      pdf.setFont("helvetica", "bold");
      pdf.setFontSize(8);
      pdf.setTextColor(...pdfColors.primaryDark);
      pdf.text("PRESENT STUDENTS", 16, 101);
      drawAttendancePdfTableHeader(pdf, 104);
    };
    drawPageHeading();
    let y = 118;
    for (const [index, student] of presentStudents.entries()) {
      pdf.setFont("helvetica", "normal");
      pdf.setFontSize(9);
      const nameLines = pdf.splitTextToSize(String(student.name || ""), 129);
      const rowHeight = Math.max(9, nameLines.length * 4.5 + 3);
      if (y + rowHeight > 276) {
        pdf.addPage();
        drawPageHeading();
        y = 118;
      }
      if (index % 2 === 0) {
        pdf.setFillColor(...pdfColors.pageTint);
        pdf.rect(16, y - 4, 178, rowHeight, "F");
      }
      pdf.setTextColor(...pdfColors.muted);
      pdf.text(String(index + 1), 20, y + 1);
      pdf.setTextColor(...pdfColors.text);
      pdf.text(String(student.rollNumber ?? "Not available"), 39, y + 1);
      pdf.text(nameLines, 60, y + 1);
      pdf.setDrawColor(...pdfColors.border);
      pdf.line(16, y + rowHeight - 4, 194, y + rowHeight - 4);
      y += rowHeight;
    }
    drawPdfFooter(pdf, reportDate);
    pdf.save(`Attendance-${reportDate}.pdf`);
  }

  function drawGamePdfSectionTitle(pdf, index, game, y) {
    pdf.setFont("helvetica", "bold");
    pdf.setFontSize(11);
    const lines = pdf.splitTextToSize(`${index + 1}. ${game.name || "Game"}`, 164);
    const height = Math.max(10, lines.length * 5 + 4);
    pdf.setFillColor(...pdfColors.soft);
    pdf.roundedRect(16, y, 178, height, 2, 2, "F");
    pdf.setTextColor(...pdfColors.primaryDark);
    pdf.text(lines, 20, y + 6);
    return height;
  }

  async function generateGamePdf(date) {
    const datedGames = (await queryFirestoreCollection("games"))
      .filter(game => game.date === date)
      .sort((left, right) => String(left.name).localeCompare(String(right.name)));
    if (!datedGames.length) throw new Error("No saved game records exist for this date.");
    const { jsPDF } = window.jspdf;
    const pdf = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
    const winnerCount = datedGames.reduce((count, game) => count + (game.winners || []).length, 0);
    const drawPageHeading = () => {
      drawPdfReportHeader(pdf, "Sabha game winners", date);
      drawPdfSummaryCards(pdf, [
        { label: "GAMES RECORDED", value: datedGames.length },
        { label: "WINNERS", value: winnerCount },
        { label: "REMARKS", value: datedGames.filter(game => game.remarks).length }
      ]);
      pdf.setFont("helvetica", "bold");
      pdf.setFontSize(8);
      pdf.setTextColor(...pdfColors.primaryDark);
      pdf.text("GAME RESULTS", 16, 101);
    };
    drawPageHeading();
    let y = 106;
    const startContinuationPage = () => {
      pdf.addPage();
      drawPageHeading();
      y = 106;
    };

    for (const [index, game] of datedGames.entries()) {
      pdf.setFont("helvetica", "bold");
      pdf.setFontSize(11);
      const titleLines = pdf.splitTextToSize(`${index + 1}. ${game.name || "Game"}`, 164);
      const titleHeight = Math.max(10, titleLines.length * 5 + 4);
      if (y + titleHeight > 276) startContinuationPage();
      y += drawGamePdfSectionTitle(pdf, index, game, y) + 2;
      const winners = game.winners || [];
      if (!winners.length) {
        if (y + 8 > 276) startContinuationPage();
        pdf.setFont("helvetica", "italic");
        pdf.setFontSize(9);
        pdf.setTextColor(...pdfColors.muted);
        pdf.text("No winners recorded", 22, y + 4);
        y += 8;
      }
      for (const winner of winners) {
        pdf.setFont("helvetica", "normal");
        pdf.setFontSize(9);
        const winnerText = `${winner.name || "Unknown student"}${game.position ? `  |  ${game.position}` : ""}`;
        const winnerLines = pdf.splitTextToSize(winnerText, 158);
        const rowHeight = Math.max(8, winnerLines.length * 4.5 + 3);
        if (y + rowHeight > 276) {
          startContinuationPage();
          y += drawGamePdfSectionTitle(pdf, index, game, y) + 2;
        }
        pdf.setFillColor(...pdfColors.pageTint);
        pdf.roundedRect(19, y, 175, rowHeight, 1.5, 1.5, "F");
        pdf.setFillColor(...pdfColors.primary);
        pdf.circle(24, y + rowHeight / 2, 1.2, "F");
        pdf.setTextColor(...pdfColors.text);
        pdf.text(winnerLines, 29, y + 5);
        y += rowHeight + 1;
      }
      if (game.remarks) {
        pdf.setFont("helvetica", "normal");
        pdf.setFontSize(8);
        const remarkLines = pdf.splitTextToSize(`REMARKS  ${game.remarks}`, 168);
        const remarkHeight = remarkLines.length * 4 + 4;
        if (y + remarkHeight > 276) {
          startContinuationPage();
          y += drawGamePdfSectionTitle(pdf, index, game, y) + 2;
        }
        pdf.setTextColor(...pdfColors.muted);
        pdf.text(remarkLines, 22, y + 3);
        y += remarkHeight;
      }
      y += 4;
      pdf.setDrawColor(...pdfColors.border);
      pdf.line(16, y, 194, y);
      y += 6;
    }
    drawPdfFooter(pdf, date);
    pdf.save(`Sabha-Game-Winners-${date}.pdf`);
  }

  $("exportBackupButton").addEventListener("click", () => {
    exportBackup().catch(error => reportError("Could not export backup", error));
  });

  async function exportBackup() {
    if (!dataReady) throw new Error("Wait for the shared register to connect before exporting.");
    const [backupStudents, backupAttendance, backupGames] = await Promise.all([
      queryFirestoreCollection("students"),
      queryFirestoreCollection("attendance"),
      queryFirestoreCollection("games")
    ]);
    const backup = {
      exportedAt: new Date().toISOString(),
      project: firebaseConfig.projectId,
      students: backupStudents,
      attendance: backupAttendance,
      games: backupGames
    };
    const blob = new Blob([JSON.stringify(backup, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `udaynagar-mandir-backup-${today()}.json`;
    link.click();
    URL.revokeObjectURL(url);
  }

  function reportInfo(message) {
    $("toast").textContent = message;
    $("toast").classList.remove("hidden", "error-toast");
    window.clearTimeout(reportError.timeout);
    reportError.timeout = window.setTimeout(() => $("toast").classList.add("hidden"), 7000);
  }

  function formatTimestamp(value) {
    const date = timestampValue(value);
    if (!date) return "Unknown";
    const parsed = date instanceof Date ? date : new Date(date);
    return Number.isNaN(parsed.getTime()) ? "Unknown" : parsed.toLocaleString();
  }

  $("closeDetailsButton").addEventListener("click", () => $("detailsDialog").close());

  if ("serviceWorker" in navigator) {
    const appScope = new URL("./", location.href).href;
    navigator.serviceWorker.getRegistrations()
      .then(registrations => Promise.all(registrations
        .filter(registration => registration.scope === appScope)
        .map(registration => registration.unregister())))
      .catch(error => console.warn("Could not unregister the old service worker", error));
  }
  if ("caches" in window) {
    caches.keys()
      .then(keys => Promise.all(keys
        .filter(key => key.startsWith("balsabha-static-"))
        .map(key => caches.delete(key))))
      .catch(error => console.warn("Could not clear the old static cache", error));
  }
})();
