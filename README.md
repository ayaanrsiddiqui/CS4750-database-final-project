# CS4750-expense-tracker
CS4750 Final Project Expense Tracker

One Express app serves both the API (`/api/...`) and the built React frontend.

## Local development

1. Start the Cloud SQL Auth Proxy (connects to the Cloud SQL database over an encrypted tunnel):
   ```bash
   gcloud auth application-default login
   cloud-sql-proxy --port 3306 PROJECT_ID:us-east4:INSTANCE_NAME
   ```
2. Backend: `cp backend/.env.example backend/.env`, fill it in, then `cd backend && npm install && npm start`.
3. Frontend: `cd frontend && npm install && npm run dev`, open http://localhost:5173.
   Vite forwards `/api` requests to the backend on port 3000.

## Deploying to Google App Engine

Follows the course's [PHP deployment guide](https://www.cs.virginia.edu/~up3f/cs4750/supplement/php-deployment-GCP.html),
using the Node.js runtime instead of PHP. Skip its `app-engine-php` component.

### One-time setup

```bash
gcloud init                                   # new configuration, pick your coupon project
gcloud services enable sqladmin.googleapis.com
gcloud app create --region=us-east4
gcloud sql instances create INSTANCE_NAME --database-version=MYSQL_8_4 \
  --edition=enterprise --tier=db-f1-micro --region=us-east4
gcloud sql databases create expense_tracker --instance=INSTANCE_NAME
gcloud sql users create expense_app --instance=INSTANCE_NAME --prompt-for-password
```

Then load the schema and data into `expense_tracker`, through the proxy above, with the `mysql` client.

App Engine's default service account needs the **Cloud SQL Client** role. New projects grant it
Editor, which already includes that role.

### Each deploy

```bash
cd frontend && npm run build        # writes the frontend into backend/public
cd ../backend
cp app.yaml.example app.yaml        # first time only; fill in. app.yaml is gitignored: it holds secrets
gcloud app deploy
gcloud app browse
```

Check `https://PROJECT_ID.uk.r.appspot.com/api/health`. It should report `"database":"connected"`.
