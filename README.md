# Udaynagar Mandir BalSabha

Static mobile-first student register, attendance, games, and PDF website backed by Firebase.

## Firebase configuration

- Project: `attendance-sabha-games`
- Hosting site: `attendance-sabha-games`
- Firebase configuration is in `app.js`.
- The two authorised Firebase users are:
  - `hiren123@login.com`
  - `dwij123@login.com`

Passwords are not stored in this repository.

## Deploy Firestore rules

Run:

```powershell
firebase deploy --only firestore:rules,firestore:indexes
```

## Deploy to Firebase Hosting

Firebase Hosting can provide an immediate staging URL:

```powershell
firebase deploy --only hosting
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

## Backup

Use the Backup & Restore page to export JSON or CSV. JSON restores only add or update matching records and never delete existing records.
