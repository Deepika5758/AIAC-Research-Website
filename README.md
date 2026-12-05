# AIAC Research Lab Website

Official website for the **Advanced Intelligence and Applied Computing (AIAC)** research initiative at BMSIT, Department of CSE.

The website showcases research activities, research pods, projects, publications, team members, and student opportunities across areas such as Kannada NLP, edge computer vision, and video analytics.

## 1. Project Overview

The AIAC Research Lab Website provides a central platform to explore the lab's research activities and information.

### Website sections

- Home
- Research
- Research Pods
- Pod Details
- People
- Projects
- Publications
- Research Outputs
- Updates
- Student Application Form

## 2. Technologies Used

### Frontend
- HTML
- CSS
- JavaScript

### Backend
- Python
- FastAPI
- Uvicorn

### Database
- Supabase
- PostgreSQL
- Row Level Security (RLS)

## 3. Project Structure

```text
AIAC-Website/
├── assets/
├── backend/
│   ├── app/
│   │   ├── core/
│   │   ├── database/
│   │   ├── models/
│   │   ├── routers/
│   │   ├── schemas/
│   │   ├── services/
│   │   └── main.py
│   ├── migrations/
│   ├── tests/
│   ├── .env.example
│   ├── requirements.txt
│   └── README.md
├── application.html
├── index.html
├── intake.html
├── outputs.html
├── people.html
├── pod-detail.html
├── pod.html
├── pods.html
├── projects.html
├── publications.html
├── reproducibility.html
├── research.html
├── updates.html
├── .gitignore
└── README.md
```

## 4. Backend Features

The backend currently provides:

- Supabase PostgreSQL integration
- Student application submission API
- Application input validation
- Duplicate application protection
- Database Row Level Security (RLS)
- Health and root endpoints
- Automated backend tests

For backend installation, configuration, API documentation, and testing instructions, see [`backend/README.md`](backend/README.md).

## 5. Running the Backend Locally

Open PowerShell from the project root:

```powershell
cd backend
python -m venv venv
.\venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt
Copy-Item .env.example .env
```

Configure your Supabase credentials in `backend/.env`.

Start the API:

```powershell
python -m uvicorn app.main:app --reload --host 127.0.0.1 --port 8000
```

API documentation:

- Swagger: http://127.0.0.1:8000/docs
- ReDoc: http://127.0.0.1:8000/redoc

## 6. Running Backend Tests

From the `backend` directory:

```powershell
python -m unittest discover -s tests -v
```

## 7. Security

- Environment variables and credentials must remain private.
- The Supabase service-role key must only be used by trusted backend code.
- Never expose private database credentials in frontend code.
- Database access is protected using Row Level Security (RLS).

## 8. Project Status

The website frontend and initial backend foundation are available in this repository.

The backend currently supports student application submission and Supabase database integration. Additional API modules can be developed as the project expands.

---

**AIAC Research Lab**
Advanced Intelligence and Applied Computing
BMSIT, Department of CSE