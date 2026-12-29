# Udaynagar Mandir BalSabha

Mobile-first Sabha portal backed by the existing Firebase project. The Overview follows the supplied weekly-records design with a session selector, quick actions, a summary, and separate attendance/game-winner tabs. The bottom navigation has Overview, Attendance, Winners, and Students; Winners also has its own page and independent save, history, and PDF workflow.

## Firebase configuration

- Project: `attendance-sabha-games`
- Hosting site: `udaynagar-mandir`
- Firebase configuration is in `app.js`.
- The two authorised Firebase users are:
  - `hiren@login.com`
  - `dwij@login.com`

Passwords are not stored in this repository.

## Deploy Firestore rules

Run:

```powershell
firebase deploy --only firestore:rules,firestore:indexes
```

## Deploy to Firebase Hosting

Firebase Hosting can provide an immediate staging URL:

```powershell
firebase deploy --only hosting:udaynagar-mandir
```

## Deploy to GitHub Pages

1. Create a GitHub repository and push this folder.
2. In repository Settings > Pages, select **Deploy from a branch**.
3. Select the branch and `/ (root)`.
4. Use the generated GitHub Pages URL.
5. Firebase Authentication > Settings > Authorized domains must include the GitHub Pages hostname.

GitHub Pages hosts only the website. Firestore remains stored in the Firebase project.

## Security

Only the Hiren and Dwij Firebase Authentication UID documents in `authorisedUsers` are accepted. Authentication and Firestore rules both enforce access. Do not add an account registration page.
Student records are loaded from authenticated Firestore data and are not bundled in the public client. Add or maintain students from the Students page.

Attendance is saved to Firestore by date and produces an attendance-only PDF. Game Winners is a separate page backed by the shared `games` collection. Add one or more games with searchable student winners, optional rank and remarks, then choose **Save Game Records** to publish all pending additions, edits, and deletions together. Saved game records are grouped by Sabha date, can be edited or deleted, and each date has its own game-winners-only PDF. Both PDF exports use the portal's warm rust-and-rose theme, session summary cards, structured record sections, and page-numbered footers.

New attendance records contain a full snapshot of each student's ID, name, roll number, and present/absent status. Revisions are checked in a Firestore transaction so a stale edit cannot silently replace a newer one. Older records remain readable; records created before full snapshots can only show the data they originally stored.

Attendance leaders remain hidden until 10 Sabha sessions are saved, then show at most the top three students by attendance rate. Rankings update live as an attendance record is marked or edited, but an unsaved session does not count toward the 10-session unlock. Ties share the same rank.

The portal does not use a service worker, Firestore offline persistence, or browser storage for records. Reads and writes require an internet connection. The Students page has a manual JSON backup export for students, attendance, and games.

Firebase Authentication uses in-memory persistence. Users remain signed in while the page is open, but must sign in again after reloading or reopening the website.

Required portal form values are validated in JavaScript with accessible inline messages; native browser form-validation popups are disabled.

## Local checks

```powershell
node --check app.js
Get-Content firebase.json | ConvertFrom-Json | Out-Null
```
