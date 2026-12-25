# Security

## Report a vulnerability

On the repository’s **Security** tab, choose **Report a vulnerability** to contact the maintainers privately. If the button is unavailable, email [hello@ownplan.org](mailto:hello@ownplan.org) with the subject **Ownplan security report** and a short description. Ask for a secure channel before sending sensitive details. Keep security reports out of public issues and pull requests.

In the private report, include the commit, affected component, prerequisites, what you observed and the impact. Use a minimal example on your own installation. Remove real project data, passwords, API keys, session cookies and account identifiers. Please allow time to investigate before publishing details.

## Operating Ownplan

- Use the current `main` branch when checking whether a problem is still present. Report older affected builds too, especially for saves that can lose data.
- Keep the Vite development server on loopback. Its local save API writes files without login.
- For the Worker, configure secrets outside Git and restrict access while creating the first owner account. The [hosting guide](docs/hosting.md) explains the optional services.
- Treat public demos as public data. The browser receives the geometry even when the app hides export controls.
- If a credential enters a commit, revoke or rotate it immediately and tell the maintainer privately. Removing it from a later commit leaves earlier copies accessible.
