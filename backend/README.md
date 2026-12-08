# AIAC Research Lab Website - Backend

Backend API service for the **Advanced Intelligence and Applied Computing (AIAC)** research initiative at BMSIT, Department of CSE.

Built using **Python, FastAPI, and Supabase PostgreSQL**.

## 1. Overview

The backend provides the API and database foundation for the AIAC Research Lab website.

Current functionality:

- Supabase PostgreSQL integration
- Student application submission
- Input validation and duplicate application protection
- Database access control using Row Level Security (RLS)
- Root and health endpoints
- Automated backend tests

The application follows a modular structure using routers, schemas, services, and database connection helpers.

## 2. Project Structure

```text
backend/
├── app/
│   ├── main.py
│   ├── core/
│   │   └── config.py
│   ├── database/
│   │   └── connection.py
│   ├── models/
│   │   └── __init__.py
│   ├── routers/
│   │   └── applications.py
│   ├── schemas/
│   │   └── application.py
│   └── services/
│       └── application_service.py
├── migrations/
│   └── 001_initial_schema.sql
├── tests/
│   ├── test_health.py
│   ├── test_application_validation.py
│   └── test_application_api.py
├── .env.example
├── requirements.txt
└── README.md
```

## 3. Technologies

- Python 3.10+
- FastAPI
- Uvicorn
- Supabase Python Client
- PostgreSQL
- python-dotenv
- psycopg2-binary

## 4. Database

The Supabase database contains 13 tables:

- pods
- milestone_definitions
- resources
- pod_resources
- people
- person_roles
- person_pods
- councils
- projects
- outputs
- output_authors
- updates
- student_applications

Row Level Security (RLS) is enabled on all 13 tables.

The `student_applications` table contains private application information. Its access is restricted through database policies. The backend uses a service-role client for application submission.

The service-role key must remain private and must never be exposed in frontend code or committed to Git.

## 5. Installation

### Prerequisites

- Python 3.10 or later
- Git
- Supabase project credentials

### Step 1: Open the backend folder

```powershell
cd backend
```

### Step 2: Create a virtual environment

```powershell
python -m venv venv
```

### Step 3: Activate the environment

Windows PowerShell:

```powershell
.\venv\Scripts\Activate.ps1
```

### Step 4: Install dependencies

```powershell
python -m pip install -r requirements.txt
```

### Step 5: Configure environment variables

Create your local environment file:

```powershell
Copy-Item .env.example .env
```

Configure the following values inside `backend/.env`:

```env
SUPABASE_URL=your_supabase_project_url
SUPABASE_KEY=your_supabase_anon_key
SUPABASE_SERVICE_ROLE_KEY=your_supabase_service_role_key
```

JWT verification variables (`SUPABASE_JWT_*`, `SUPABASE_JWKS_URL`) are listed in `.env.example`. Leave them blank until the live signing configuration is verified.

Use your own Supabase project credentials. Never commit the actual `.env` file.

## 6. Running the Backend

From the `backend` directory, with the virtual environment activated:

```powershell
python -m uvicorn app.main:app --reload --host 127.0.0.1 --port 8000
```

The API will be available at:

`http://127.0.0.1:8000`

### API documentation

- Swagger UI: `http://127.0.0.1:8000/docs`
- ReDoc: `http://127.0.0.1:8000/redoc`

Stop the server using `Ctrl + C`.

## 7. API Endpoints

| Method | Endpoint | Description |
|---|---|---|
| GET | `/` | Returns API information |
| GET | `/health` | Returns backend status and Supabase configuration indicator |
| POST | `/api/v1/applications/` | Submits a student application |
| GET | `/api/v1/auth/me` | Returns the caller's own account, canonical role, status and assigned pod (Bearer token required; fails closed with 503 until JWT config and migration 002 are in place) |
| GET | `/api/v1/admin/applications` | Paginated application listing (**Admin-only** in the initial release) |
| GET | `/api/v1/admin/applications/{application_id}` | Application detail with review history (Admin-only) |
| POST | `/api/v1/admin/applications/{application_id}/review` | Record a review / recommendation (Admin-only) |
| PATCH | `/api/v1/admin/applications/{application_id}/status` | Status change incl. approve/reject (Admin-only) |
| POST | `/api/v1/admin/applications/{application_id}/provision` | Provision a pending institutional account + invitation for an approved application (Admin-only) |
| GET | `/api/v1/admin/applications/{application_id}/provisioning` | Provisioning / invitation status (Admin-only) |
| GET | `/api/v1/admin/users` | Search / filter / paginate institutional accounts (Admin-only) |
| GET | `/api/v1/admin/users/{user_id}` | Account detail incl. role and assigned pod (Admin-only) |
| PATCH | `/api/v1/admin/users/{user_id}/role` | Assign a non-admin role (Admin-only) |
| PATCH | `/api/v1/admin/users/{user_id}/status` | Activate / suspend / deactivate / reactivate (Admin-only) |
| GET / PUT / DELETE | `/api/v1/admin/users/{user_id}/pod` | Read / assign or change / remove the member's pod (Admin-only) |
| GET | `/api/v1/admin/pods` | Pods for the assignment dropdown (Admin-only) |

### Application submission responses

- `201 Created`: Application submitted successfully.
- `409 Conflict`: Duplicate USN or email.
- `422 Unprocessable Entity`: Request validation failed.
- `500 Internal Server Error`: Unexpected submission failure.

A successful application response contains:

- `message`
- `application_ref`
- `submitted_at`

The application reference is generated by the backend.

## 8. Running Tests

The project uses Python's built-in `unittest` framework.

From the backend directory:

```powershell
python -m unittest discover -s tests -v
```

The current test suite contains 200 tests covering:

- Root and health endpoints
- Application input validation
- USN and email normalization
- Invalid input handling
- API success and error handling
- Stateless JWT verification (synthetic local keys only)
- Database-backed account status and role authorization (injected test doubles)
- `GET /api/v1/auth/me`, CORS `PATCH` preflight, application status transition matrix

- Admin Application Management APIs (Admin-only initial release, transitions, idempotency, atomic failure paths)
- Account provisioning with an injected Supabase Auth admin double (no real users or emails)
- Admin User Management and basic pod assignment

See `docs/phase7b/account-provisioning-user-management.md`, `docs/phase7b/admin-application-management-api.md` and `docs/phase7b/auth-rbac-backend-foundation.md` for the authentication design and required JWT configuration.

## 9. Security Notes

- Keep `.env` private.
- Never commit Supabase credentials.
- Never expose the service-role key in frontend code.
- Use the service-role client only in trusted backend operations.
- Maintain RLS policies to restrict database access.
- Use appropriate CORS origins when deploying.

## 10. Project Status

The current backend foundation includes Supabase integration, student application submission, database security policies, API endpoints, and automated tests.

Additional modules can be integrated as the website develops.

---

**AIAC Research Lab Website**
Advanced Intelligence and Applied Computing
BMSIT, Department of CSE