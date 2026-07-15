"""
Video KYC Verification Application
-----------------------------------
A Flask backend that drives a multi-step, webcam-based KYC wizard.

Data model: one row per "application" in SQLite. Each wizard step
updates that row (personal details, or a captured image path).
Images are stored on local disk under static/uploads/<application_id>/.

No real government API integration is performed — this is a demo
workflow that captures, previews, and stores data locally as per
the assignment's "Important Notes" section.
"""

import os
import re
import sqlite3
import uuid
from datetime import datetime, date

from flask import (
    Flask, request, jsonify, session, send_from_directory, render_template
)
from werkzeug.utils import secure_filename

BASE_DIR = os.path.abspath(os.path.dirname(__file__))
UPLOAD_ROOT = os.path.join(BASE_DIR, "static", "uploads")
DB_PATH = os.path.join(BASE_DIR, "instance", "kyc.db")

os.makedirs(UPLOAD_ROOT, exist_ok=True)
os.makedirs(os.path.dirname(DB_PATH), exist_ok=True)

app = Flask(__name__)
app.secret_key = os.environ.get("KYC_SECRET_KEY", "dev-secret-change-in-production")
app.config["MAX_CONTENT_LENGTH"] = 8 * 1024 * 1024  # 8 MB max upload

# Columns that hold captured-image file paths, keyed by "step" name
IMAGE_STEPS = {
    "applicant_face": "applicant_face_path",
    "applicant_aadhaar": "applicant_aadhaar_path",
    "applicant_pan": "applicant_pan_path",
    "applicant_ration": "applicant_ration_path",
    "co_face": "co_face_path",
    "co_aadhaar": "co_aadhaar_path",
    "co_pan": "co_pan_path",
    "co_ration": "co_ration_path",
}

ALL_COLUMNS = [
    "id", "applicant_name", "applicant_dob",
    "applicant_face_path", "applicant_aadhaar_path",
    "applicant_pan_path", "applicant_ration_path",
    "co_name", "co_dob",
    "co_face_path", "co_aadhaar_path",
    "co_pan_path", "co_ration_path",
    "status", "created_at", "submitted_at",
]


# --------------------------------------------------------------------------
# Database helpers
# --------------------------------------------------------------------------

def get_db():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    return conn


def init_db():
    conn = get_db()
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS applications (
            id TEXT PRIMARY KEY,
            applicant_name TEXT,
            applicant_dob TEXT,
            applicant_face_path TEXT,
            applicant_aadhaar_path TEXT,
            applicant_pan_path TEXT,
            applicant_ration_path TEXT,
            co_name TEXT,
            co_dob TEXT,
            co_face_path TEXT,
            co_aadhaar_path TEXT,
            co_pan_path TEXT,
            co_ration_path TEXT,
            status TEXT DEFAULT 'in_progress',
            created_at TEXT,
            submitted_at TEXT
        )
        """
    )
    conn.commit()
    conn.close()


def row_to_dict(row):
    if row is None:
        return None
    d = dict(row)
    # Expose web-accessible URLs instead of raw filesystem paths
    for col in [
        "applicant_face_path", "applicant_aadhaar_path", "applicant_pan_path",
        "applicant_ration_path", "co_face_path", "co_aadhaar_path",
        "co_pan_path", "co_ration_path",
    ]:
        if d.get(col):
            rel = os.path.relpath(d[col], os.path.join(BASE_DIR, "static"))
            d[col + "_url"] = "/static/" + rel.replace(os.sep, "/")
    return d


def get_current_application():
    app_id = session.get("app_id")
    if not app_id:
        return None
    conn = get_db()
    row = conn.execute(
        "SELECT * FROM applications WHERE id = ?", (app_id,)
    ).fetchone()
    conn.close()
    return row


def require_application():
    row = get_current_application()
    if row is None:
        return None, (jsonify({"error": "No active application. Start over."}), 400)
    return row, None


# --------------------------------------------------------------------------
# Validation helpers
# --------------------------------------------------------------------------

def validate_name(name):
    if not name or not name.strip():
        return "Full name is required."
    if len(name.strip()) < 2:
        return "Full name looks too short."
    if not re.match(r"^[A-Za-z .'-]+$", name.strip()):
        return "Full name should contain only letters and spaces."
    return None


def validate_dob(dob_str):
    if not dob_str:
        return "Date of birth is required."
    try:
        dob = datetime.strptime(dob_str, "%Y-%m-%d").date()
    except ValueError:
        return "Date of birth must be a valid date (YYYY-MM-DD)."
    today = date.today()
    if dob >= today:
        return "Date of birth must be in the past."
    age = (today - dob).days / 365.25
    if age > 120:
        return "Date of birth is not plausible."
    return None


# --------------------------------------------------------------------------
# Page routes
# --------------------------------------------------------------------------

@app.route("/")
def index():
    return render_template("index.html")


# --------------------------------------------------------------------------
# API: lifecycle
# --------------------------------------------------------------------------

@app.route("/api/start", methods=["POST"])
def api_start():
    app_id = str(uuid.uuid4())
    conn = get_db()
    conn.execute(
        "INSERT INTO applications (id, status, created_at) VALUES (?, 'in_progress', ?)",
        (app_id, datetime.utcnow().isoformat()),
    )
    conn.commit()
    conn.close()
    session["app_id"] = app_id
    os.makedirs(os.path.join(UPLOAD_ROOT, app_id), exist_ok=True)
    return jsonify({"application_id": app_id})


@app.route("/api/application", methods=["GET"])
def api_get_application():
    row = get_current_application()
    if row is None:
        return jsonify({"application": None})
    return jsonify({"application": row_to_dict(row)})


@app.route("/api/personal-details", methods=["POST"])
def api_personal_details():
    row, err = require_application()
    if err:
        return err
    data = request.get_json(force=True, silent=True) or {}
    name = (data.get("full_name") or "").strip()
    dob = (data.get("dob") or "").strip()

    errors = {}
    name_err = validate_name(name)
    dob_err = validate_dob(dob)
    if name_err:
        errors["full_name"] = name_err
    if dob_err:
        errors["dob"] = dob_err
    if errors:
        return jsonify({"errors": errors}), 400

    conn = get_db()
    conn.execute(
        "UPDATE applications SET applicant_name = ?, applicant_dob = ? WHERE id = ?",
        (name, dob, row["id"]),
    )
    conn.commit()
    conn.close()
    return jsonify({"ok": True})


@app.route("/api/co-applicant-details", methods=["POST"])
def api_co_applicant_details():
    row, err = require_application()
    if err:
        return err
    data = request.get_json(force=True, silent=True) or {}
    name = (data.get("full_name") or "").strip()
    dob = (data.get("dob") or "").strip()

    errors = {}
    name_err = validate_name(name)
    dob_err = validate_dob(dob)
    if name_err:
        errors["full_name"] = name_err
    if dob_err:
        errors["dob"] = dob_err
    if errors:
        return jsonify({"errors": errors}), 400

    conn = get_db()
    conn.execute(
        "UPDATE applications SET co_name = ?, co_dob = ? WHERE id = ?",
        (name, dob, row["id"]),
    )
    conn.commit()
    conn.close()
    return jsonify({"ok": True})


@app.route("/api/capture", methods=["POST"])
def api_capture():
    row, err = require_application()
    if err:
        return err

    step = request.form.get("step")
    if step not in IMAGE_STEPS:
        return jsonify({"error": f"Unknown capture step '{step}'."}), 400

    file = request.files.get("image")
    if not file or file.filename == "":
        return jsonify({"error": "No image file received."}), 400

    ext = ".jpg"
    filename = secure_filename(f"{step}{ext}")
    app_dir = os.path.join(UPLOAD_ROOT, row["id"])
    os.makedirs(app_dir, exist_ok=True)
    save_path = os.path.join(app_dir, filename)
    file.save(save_path)

    column = IMAGE_STEPS[step]
    conn = get_db()
    conn.execute(
        f"UPDATE applications SET {column} = ? WHERE id = ?",
        (save_path, row["id"]),
    )
    conn.commit()
    conn.close()

    rel = os.path.relpath(save_path, os.path.join(BASE_DIR, "static"))
    url = "/static/" + rel.replace(os.sep, "/") + f"?t={int(datetime.utcnow().timestamp())}"
    return jsonify({"ok": True, "url": url})


REQUIRED_FOR_SUBMIT = [
    "applicant_name", "applicant_dob", "applicant_face_path",
    "applicant_aadhaar_path", "applicant_pan_path", "applicant_ration_path",
    "co_name", "co_dob", "co_face_path",
    "co_aadhaar_path", "co_pan_path", "co_ration_path",
]


@app.route("/api/submit", methods=["POST"])
def api_submit():
    row, err = require_application()
    if err:
        return err

    d = row_to_dict(row)
    missing = [f for f in REQUIRED_FOR_SUBMIT if not d.get(f)]
    if missing:
        return jsonify({"error": "Application incomplete.", "missing": missing}), 400

    conn = get_db()
    conn.execute(
        "UPDATE applications SET status = 'completed', submitted_at = ? WHERE id = ?",
        (datetime.utcnow().isoformat(), row["id"]),
    )
    conn.commit()
    conn.close()
    return jsonify({"ok": True, "message": "Video KYC Verification Completed Successfully."})


@app.route("/static/uploads/<path:filename>")
def uploaded_file(filename):
    return send_from_directory(UPLOAD_ROOT, filename)


if __name__ == "__main__":
    init_db()
    port = int(os.environ.get("PORT", 5000))
    app.run(host="0.0.0.0", port=port, debug=True)
else:
    init_db()
