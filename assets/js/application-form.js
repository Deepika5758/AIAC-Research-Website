(function () {
  "use strict";

  const DEFAULT_API_BASE = 'http://127.0.0.1:8000';

  function getApplicationsApiUrl() {
    const raw = String(window.AIAC_API_BASE || DEFAULT_API_BASE).trim().replace(/\/+$/, '');
    try {
      const url = new URL(raw);
      if (url.protocol === 'https:' || url.protocol === 'http:') {
        return url.origin + url.pathname.replace(/\/+$/, '') + '/api/v1/applications/';
      }
    } catch (_err) {
      // Fall back to default local backend base URL
    }
    return DEFAULT_API_BASE + '/api/v1/applications/';
  }

  document.addEventListener("DOMContentLoaded", () => {
    const form = document.getElementById("student-application-form");
    const status = document.getElementById("application-status");

    if (!form || !status) return;

    form.addEventListener("submit", async (event) => {
      event.preventDefault();

      if (!form.reportValidity()) return;

      const data = new FormData(form);

      const application = {
        full_name: data.get("fullName").trim(),
        usn: data.get("usn").trim().toUpperCase(),
        college_email: data.get("collegeEmail").trim().toLowerCase(),
        phone: data.get("phone").trim(),
        college: data.get("college").trim(),
        program: data.get("program").trim(),
        study_year: data.get("studyYear"),
        github_url: data.get("githubUrl").trim(),
        research_interest: data.get("researchInterest").trim(),
        experience: data.get("experience").trim(),
        motivation: data.get("motivation").trim(),
        weekly_hours: data.get("weeklyHours"),
        evaluation_acknowledged: form.elements.namedItem(
          "evaluationAcknowledged",
        ).checked,
      };

      const submitButton = form.querySelector('button[type="submit"]');
      submitButton.disabled = true;
      submitButton.querySelector("span").textContent = "SUBMITTING...";

      status.className =
        "mb-4 rounded-md border border-blue-200 bg-blue-50 px-4 py-3 text-sm text-blue-800 dark:border-blue-900 dark:bg-blue-950/30 dark:text-blue-300";
      status.textContent = "Submitting your application...";

      try {
        const response = await fetch(getApplicationsApiUrl(), {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify(application),
        });

        const result = await response.json().catch(() => ({}));

        if (!response.ok) {
          const message = Array.isArray(result.detail)
            ? result.detail.map((error) => error.msg).join(", ")
            : result.detail || "Application submission failed.";

          throw new Error(message);
        }

        if (!result || !result.application_ref) {
          throw new Error('Unexpected response from server.');
        }

        status.className =
          "mb-4 rounded-md border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/30 px-4 py-3 text-sm text-emerald-800 dark:text-emerald-300";

        status.textContent = `Application submitted successfully! Reference: ${result.application_ref}`;

        form.reset();
      } catch (error) {
        status.className =
          "mb-4 rounded-md border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/30 px-4 py-3 text-sm text-red-800 dark:text-red-300";

        status.textContent =
          error instanceof TypeError
            ? "Could not connect to the AIAC server. Please ensure the backend is running."
            : error.message;
      } finally {
        submitButton.disabled = false;
        submitButton.querySelector('span').textContent = 'SUBMIT APPLICATION';
      }
    });
  });
})();
