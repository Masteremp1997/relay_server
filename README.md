# Standalone CashBook Cloud Relay

This is a standalone, lightweight WebSocket Cloud Relay server for proxying secure HTTP requests from cashiers on remote networks (Wi-Fi/Mobile Data) to your offline-first local server (Office PC).

---

## 🚀 Deployment Instructions (Render or Railway)

### Step 1: Create a GitHub Repository
1. Go to [GitHub](https://github.com) and create a new **Private** or **Public** repository (e.g., `cashbook-cloud-relay`).
2. Initialize and push only the contents of this folder (`relay_server/`) to your repository:
   ```bash
   git init
   git add .
   git commit -m "Initial commit"
   git branch -M main
   git remote add origin YOUR_GITHUB_REPO_URL
   git push -u origin main
   ```

### Step 2: Deploy to Render (Free Web Service)
1. Log in to [Render.com](https://render.com).
2. Click **New +** and select **Web Service**.
3. Connect your GitHub account and choose the `cashbook-cloud-relay` repository.
4. Set the following settings:
   - **Name:** `paintmartbook-relay` (or whatever you prefer)
   - **Language:** `Node`
   - **Build Command:** `npm install`
   - **Start Command:** `npm start`
   - **Instance Type:** `Free`
5. Click **Deploy Web Service**.

Render will provision a permanent URL (e.g., `https://paintmartbook-relay.onrender.com`).

---

## 🔒 Configuration (Environment Variables)

By default, the relay uses:
- **`PORT`**: Provided automatically by Render.
- **`RELAY_SECRET`**: `mastersecret`

You can customize the secret by adding environment variables in Render's **Environment** tab:
- Set `RELAY_SECRET` to a custom secret key (e.g., `my_secure_secret`).

Make sure your local office PC server `index.js` configuration matches:
- **`RELAY_HOST`**: `paintmartbook-relay.onrender.com`
- **`RELAY_SECRET`**: `my_secure_secret`
