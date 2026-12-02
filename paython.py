import sqlite3
from datetime import datetime, timedelta
from flask import Flask, jsonify, request, render_template

app = Flask(__name__)
DB_NAME = "mtu_system.db"


def get_db_connection():
    conn = sqlite3.connect(DB_NAME)
    conn.row_factory = sqlite3.Row
    return conn


# Allow Ranbo UI & Beki Scanner to connect from any port/origin without CORS errors
@app.after_request
def add_cors_headers(response):
    response.headers["Access-Control-Allow-Origin"] = "*"
    response.headers["Access-Control-Allow-Headers"] = "Content-Type, Authorization"
    response.headers["Access-Control-Allow-Methods"] = "GET, POST, PUT, OPTIONS"
    return response


def detect_meal_session():
    hour = datetime.now().hour
    if 6 <= hour < 10:
        return "Breakfast"
    elif 11 <= hour < 15:
        return "Lunch"
    return "Dinner"


def find_student(cursor, identifier):
    identifier = (identifier or "").strip()
    if not identifier:
        return None
    return cursor.execute(
        "SELECT * FROM students WHERE student_id = ? OR qr_token = ?",
        (identifier, identifier)
    ).fetchone()


def init_db():
    conn = get_db_connection()
    cursor = conn.cursor()

    # 1. Unified One-Card students table (Cafe, Dorm, Library, Clinic, Clearance)
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS students (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            student_id TEXT UNIQUE NOT NULL,
            full_name TEXT NOT NULL,
            department TEXT NOT NULL,
            batch_year TEXT NOT NULL,
            dorm_block TEXT DEFAULT 'Block 50',
            dorm_room TEXT DEFAULT 'Room 101',
            meal_type TEXT DEFAULT 'Regular',          -- 'Fasting' or 'Regular'
            library_status TEXT DEFAULT 'Cleared',     -- 'Cleared' or 'Pending'
            clinic_status TEXT DEFAULT 'Active',       -- 'Active' or 'Hold'
            clearance_status TEXT DEFAULT 'Pending',   -- 'Cleared' or 'Pending'
            print_allowed INTEGER DEFAULT 0,           -- 0 = Blocked, 1 = Allowed
            qr_token TEXT UNIQUE NOT NULL
        )
    """)

    student_cols = [row["name"] for row in cursor.execute("PRAGMA table_info(students)").fetchall()]
    if "clinic_status" not in student_cols:
        cursor.execute("ALTER TABLE students ADD COLUMN clinic_status TEXT DEFAULT 'Active'")

    # 2. Cafeteria meal logs (prevents double-eating per date & meal_session)
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS meal_logs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            student_id TEXT NOT NULL,
            meal_date TEXT NOT NULL,
            meal_session TEXT NOT NULL,                -- 'Breakfast', 'Lunch', 'Dinner'
            status TEXT NOT NULL,                      -- 'GRANTED'
            scanned_at TEXT NOT NULL,
            sync_source TEXT DEFAULT 'ONLINE',         -- 'ONLINE' or 'OFFLINE_SYNC'
            UNIQUE(student_id, meal_date, meal_session)
        )
    """)

    meal_cols = [row["name"] for row in cursor.execute("PRAGMA table_info(meal_logs)").fetchall()]
    if "sync_source" not in meal_cols:
        cursor.execute("ALTER TABLE meal_logs ADD COLUMN sync_source TEXT DEFAULT 'ONLINE'")

    # 3. Clinic visit logs
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS clinic_logs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            student_id TEXT NOT NULL,
            visit_date TEXT NOT NULL,
            visited_at TEXT NOT NULL,
            reason TEXT DEFAULT 'General Clinic Visit',
            status TEXT NOT NULL,                      -- 'GRANTED'
            sync_source TEXT DEFAULT 'ONLINE'          -- 'ONLINE' or 'OFFLINE_SYNC'
        )
    """)

    clinic_cols = [row["name"] for row in cursor.execute("PRAGMA table_info(clinic_logs)").fetchall()]
    if "sync_source" not in clinic_cols:
        cursor.execute("ALTER TABLE clinic_logs ADD COLUMN sync_source TEXT DEFAULT 'ONLINE'")

    # Seed sample students if table is empty
    cursor.execute("SELECT COUNT(*) AS cnt FROM students")
    if cursor.fetchone()["cnt"] == 0:
        sample_students = [
            ("MTUUR/8751/17", "George Kebede", "Computer Science", "3rd Year", "Block 50", "Room 12", "Fasting", "Cleared", "Active", "Cleared", 1, "QR-MTU-8751-17"),
            ("MTUUR/8768/17", "Ranbo Lemita", "Computer Science", "3rd Year", "Block 50", "Room 14", "Regular", "Pending", "Active", "Pending", 0, "QR-MTU-8768-17"),
            ("MTUUR/8925/17", "Bereket Jegnaw", "Computer Science", "3rd Year", "Block 52", "Room 08", "Fasting", "Cleared", "Active", "Cleared", 1, "QR-MTU-8925-17"),
        ]
        cursor.executemany("""
            INSERT INTO students (
                student_id, full_name, department, batch_year,
                dorm_block, dorm_room, meal_type, library_status,
                clinic_status, clearance_status, print_allowed, qr_token
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """, sample_students)

    conn.commit()
    conn.close()


@app.route("/")
def home():
    return jsonify({
        "service": "MTU One-Card Backend API",
        "owner": "Backend",
        "status": "RUNNING",
        "endpoints": [
            "GET /api/health",
            "GET /api/student/<path:student_id>",
            "GET /api/students/offline_cache",
            "POST /api/scan_cafe/",
            "POST /api/scan_clinic/",
            "POST /api/sync_scans/",
            "POST /api/clearance/update",
            "GET /api/cafe/summary"
        ]
    }), 200
@app.route("/api/health", methods=["GET"])
def health_check():
    return jsonify({
        "service": "MTU One-Card Unified Backend API",
        "status": "ONLINE",
        "server_time": datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    }), 200


# Full One-Card profile + recent cafe & clinic history
@app.route("/api/student/<path:student_id>", methods=["GET"])
def get_student(student_id):
    conn = get_db_connection()
    cur = conn.cursor()
    student = find_student(cur, student_id)

    if not student:
        conn.close()
        return jsonify({"error": "Student not found"}), 404

    sid = student["student_id"]
    recent_meals = cur.execute("""
        SELECT meal_date, meal_session, scanned_at, sync_source
        FROM meal_logs
        WHERE student_id = ?
        ORDER BY id DESC LIMIT 10
    """, (sid,)).fetchall()

    recent_clinic = cur.execute("""
        SELECT visit_date, visited_at, reason, sync_source
        FROM clinic_logs
        WHERE student_id = ?
        ORDER BY id DESC LIMIT 10
    """, (sid,)).fetchall()

    conn.close()

    profile = dict(student)
    profile["recent_meals"] = [dict(r) for r in recent_meals]
    profile["recent_clinic_visits"] = [dict(r) for r in recent_clinic]
    return jsonify(profile), 200


# Offline Cache: Scanner downloads student cards once to verify offline
@app.route("/api/students/offline_cache", methods=["GET"])
def offline_cache():
    conn = get_db_connection()
    rows = conn.execute("""
        SELECT student_id, full_name, department, dorm_block, dorm_room,
               meal_type, library_status, clinic_status, clearance_status,
               print_allowed, qr_token
        FROM students
    """).fetchall()
    conn.close()

    return jsonify({
        "cached_at": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "count": len(rows),
        "students": [dict(r) for r in rows]
    }), 200


# Cafeteria Scan (Online)
@app.route("/api/scan_cafe/", methods=["POST"])
def scan_cafe():
    data = request.get_json(silent=True) or {}
    identifier = data.get("qr_token") or data.get("student_id") or ""
    meal_session = data.get("meal_session") or detect_meal_session()
    meal_date = data.get("meal_date") or datetime.now().strftime("%Y-%m-%d")
    scanned_at = data.get("scanned_at") or datetime.now().strftime("%H:%M:%S")

    if not identifier.strip():
        return jsonify({
            "status": "ERROR",
            "color": "RED",
            "message": "qr_token or student_id is required"
        }), 400

    conn = get_db_connection()
    cur = conn.cursor()
    student = find_student(cur, identifier)

    if not student:
        conn.close()
        return jsonify({
            "status": "DENIED",
            "color": "RED",
            "reason": "INVALID_QR",
            "message": "Unregistered ID or QR code."
        }), 404

    existing = cur.execute("""
        SELECT * FROM meal_logs
        WHERE student_id = ? AND meal_date = ? AND meal_session = ?
    """, (student["student_id"], meal_date, meal_session)).fetchone()

    if existing:
        conn.close()
        return jsonify({
            "status": "ALREADY_EATEN",
            "color": "RED",
            "module": "CAFE",
            "student_id": student["student_id"],
            "full_name": student["full_name"],
            "meal_session": meal_session,
            "first_scanned_at": existing["scanned_at"],
            "message": f"Already eaten {meal_session} on {meal_date} at {existing['scanned_at']}."
        }), 409

    cur.execute("""
        INSERT INTO meal_logs (student_id, meal_date, meal_session, status, scanned_at, sync_source)
        VALUES (?, ?, ?, 'GRANTED', ?, 'ONLINE')
    """, (student["student_id"], meal_date, meal_session, scanned_at))
    conn.commit()
    conn.close()

    return jsonify({
        "status": "GRANTED",
        "color": "GREEN",
        "module": "CAFE",
        "student_id": student["student_id"],
        "full_name": student["full_name"],
        "department": student["department"],
        "meal_type": student["meal_type"],
        "meal_session": meal_session,
        "meal_date": meal_date,
        "scanned_at": scanned_at,
        "message": f"Cafe access granted ({student['meal_type']} menu)."
    }), 200


# Clinic Scan (Online)
@app.route("/api/scan_clinic/", methods=["POST"])
def scan_clinic():
    data = request.get_json(silent=True) or {}
    identifier = data.get("qr_token") or data.get("student_id") or ""
    reason = (data.get("reason") or "General Clinic Visit").strip()
    visit_date = data.get("visit_date") or datetime.now().strftime("%Y-%m-%d")
    visited_at = data.get("visited_at") or datetime.now().strftime("%H:%M:%S")

    if not identifier.strip():
        return jsonify({
            "status": "ERROR",
            "color": "RED",
            "message": "qr_token or student_id is required"
        }), 400

    conn = get_db_connection()
    cur = conn.cursor()
    student = find_student(cur, identifier)

    if not student:
        conn.close()
        return jsonify({
            "status": "DENIED",
            "color": "RED",
            "reason": "INVALID_QR",
            "message": "Unregistered ID or QR code."
        }), 404

    cur.execute("""
        INSERT INTO clinic_logs (student_id, visit_date, visited_at, reason, status, sync_source)
        VALUES (?, ?, ?, ?, 'GRANTED', 'ONLINE')
    """, (student["student_id"], visit_date, visited_at, reason))
    conn.commit()
    conn.close()

    return jsonify({
        "status": "GRANTED",
        "color": "GREEN",
        "module": "CLINIC",
        "student_id": student["student_id"],
        "full_name": student["full_name"],
        "department": student["department"],
        "dorm_block": student["dorm_block"],
        "dorm_room": student["dorm_room"],
        "clinic_status": student["clinic_status"],
        "reason": reason,
        "visit_date": visit_date,
        "visited_at": visited_at,
        "message": f"Clinic visit logged for {student['full_name']}."
    }), 200


# Offline Batch Sync: Syncs queued 'cafe' and 'clinic' scans when connection returns
@app.route("/api/sync_scans/", methods=["POST"])
def sync_offline_scans():
    data = request.get_json(silent=True) or {}
    scans = data.get("scans", [])

    if not isinstance(scans, list) or len(scans) == 0:
        return jsonify({"status": "ERROR", "message": "Provide a non-empty 'scans' list"}), 400

    conn = get_db_connection()
    cur = conn.cursor()

    synced_cafe = 0
    synced_clinic = 0
    duplicates = 0
    invalid = 0
    details = []

    for item in scans:
        module = (item.get("module") or "cafe").strip().lower()
        identifier = item.get("qr_token") or item.get("student_id") or ""
        record_date = item.get("meal_date") or item.get("visit_date") or datetime.now().strftime("%Y-%m-%d")
        record_time = item.get("scanned_at") or item.get("visited_at") or datetime.now().strftime("%H:%M:%S")

        student = find_student(cur, identifier)
        if not student:
            invalid += 1
            details.append({"input": identifier, "module": module, "result": "INVALID_STUDENT"})
            continue

        if module == "clinic":
            reason = (item.get("reason") or "Offline Clinic Visit").strip()
            cur.execute("""
                INSERT INTO clinic_logs (student_id, visit_date, visited_at, reason, status, sync_source)
                VALUES (?, ?, ?, ?, 'GRANTED', 'OFFLINE_SYNC')
            """, (student["student_id"], record_date, record_time, reason))
            synced_clinic += 1
            details.append({"student_id": student["student_id"], "module": "clinic", "result": "SYNCED"})
        else:
            meal_session = item.get("meal_session") or "Lunch"
            try:
                cur.execute("""
                    INSERT INTO meal_logs (student_id, meal_date, meal_session, status, scanned_at, sync_source)
                    VALUES (?, ?, ?, 'GRANTED', ?, 'OFFLINE_SYNC')
                """, (student["student_id"], record_date, meal_session, record_time))
                synced_cafe += 1
                details.append({"student_id": student["student_id"], "module": "cafe", "result": "SYNCED"})
            except sqlite3.IntegrityError:
                duplicates += 1
                details.append({"student_id": student["student_id"], "module": "cafe", "result": "DUPLICATE_SKIPPED"})

    conn.commit()
    conn.close()

    return jsonify({
        "status": "SYNC_COMPLETE",
        "synced_cafe_count": synced_cafe,
        "synced_clinic_count": synced_clinic,
        "total_synced": synced_cafe + synced_clinic,
        "duplicate_count": duplicates,
        "invalid_count": invalid,
        "details": details
    }), 200


# Clearance, Library, Clinic & Print Permission Update
@app.route("/api/clearance/update", methods=["POST"])
def update_clearance():
    data = request.get_json(silent=True) or {}
    student_id = (data.get("student_id") or "").strip()
    library_status = data.get("library_status")
    clinic_status = data.get("clinic_status")
    clearance_status = data.get("clearance_status")

    if not student_id:
        return jsonify({"error": "student_id is required"}), 400

    conn = get_db_connection()
    cur = conn.cursor()
    student = cur.execute(
        "SELECT * FROM students WHERE student_id = ?", (student_id,)
    ).fetchone()

    if not student:
        conn.close()
        return jsonify({"error": "Student not found"}), 404

    new_lib = library_status if library_status in ("Cleared", "Pending") else student["library_status"]
    new_cli = clinic_status if clinic_status in ("Active", "Hold") else student["clinic_status"]
    new_clr = clearance_status if clearance_status in ("Cleared", "Pending") else student["clearance_status"]

    print_allowed = 1 if (
        new_lib == "Cleared" and new_clr == "Cleared" and new_cli == "Active"
    ) else 0

    cur.execute("""
        UPDATE students
        SET library_status = ?, clinic_status = ?, clearance_status = ?, print_allowed = ?
        WHERE student_id = ?
    """, (new_lib, new_cli, new_clr, print_allowed, student_id))
    conn.commit()
    conn.close()

    return jsonify({
        "status": "UPDATED",
        "student_id": student_id,
        "library_status": new_lib,
        "clinic_status": new_cli,
        "clearance_status": new_clr,
        "print_allowed": print_allowed
    }), 200


# Cafe Summary: Daily, Weekly & Monthly registered/served students + meals
@app.route("/api/cafe/summary", methods=["GET"])
def cafe_summary():
    ref_str = request.args.get("date")
    try:
        ref_date = datetime.strptime(ref_str, "%Y-%m-%d").date() if ref_str else datetime.now().date()
    except ValueError:
        return jsonify({"error": "Invalid date format. Use YYYY-MM-DD"}), 400

    day_str = ref_date.strftime("%Y-%m-%d")
    week_start = (ref_date - timedelta(days=ref_date.weekday())).strftime("%Y-%m-%d")
    week_end = (ref_date + timedelta(days=6 - ref_date.weekday())).strftime("%Y-%m-%d")
    month_prefix = ref_date.strftime("%Y-%m")

    conn = get_db_connection()
    cur = conn.cursor()

    daily_row = cur.execute("""
        SELECT
            COUNT(DISTINCT m.student_id) AS unique_students,
            COUNT(*) AS total_meals,
            COALESCE(SUM(CASE WHEN s.meal_type = 'Fasting' THEN 1 ELSE 0 END), 0) AS fasting_count,
            COALESCE(SUM(CASE WHEN s.meal_type = 'Regular' THEN 1 ELSE 0 END), 0) AS regular_count
        FROM meal_logs m
        LEFT JOIN students s ON m.student_id = s.student_id
        WHERE m.meal_date = ? AND m.status = 'GRANTED'
    """, (day_str,)).fetchone()

    daily_by_session = cur.execute("""
        SELECT meal_session, COUNT(*) AS total_meals, COUNT(DISTINCT student_id) AS unique_students
        FROM meal_logs
        WHERE meal_date = ? AND status = 'GRANTED'
        GROUP BY meal_session
    """, (day_str,)).fetchall()

    weekly_row = cur.execute("""
        SELECT
            COUNT(DISTINCT m.student_id) AS unique_students,
            COUNT(*) AS total_meals,
            COALESCE(SUM(CASE WHEN s.meal_type = 'Fasting' THEN 1 ELSE 0 END), 0) AS fasting_count,
            COALESCE(SUM(CASE WHEN s.meal_type = 'Regular' THEN 1 ELSE 0 END), 0) AS regular_count
        FROM meal_logs m
        LEFT JOIN students s ON m.student_id = s.student_id
        WHERE m.meal_date BETWEEN ? AND ? AND m.status = 'GRANTED'
    """, (week_start, week_end)).fetchone()

    weekly_by_day = cur.execute("""
        SELECT meal_date, COUNT(DISTINCT student_id) AS unique_students, COUNT(*) AS total_meals
        FROM meal_logs
        WHERE meal_date BETWEEN ? AND ? AND m.status = 'GRANTED'
        GROUP BY meal_date
        ORDER BY meal_date ASC
    """.replace("m.status", "status"), (week_start, week_end)).fetchall()

    monthly_row = cur.execute("""
        SELECT
            COUNT(DISTINCT m.student_id) AS unique_students,
            COUNT(*) AS total_meals,
            COALESCE(SUM(CASE WHEN s.meal_type = 'Fasting' THEN 1 ELSE 0 END), 0) AS fasting_count,
            COALESCE(SUM(CASE WHEN s.meal_type = 'Regular' THEN 1 ELSE 0 END), 0) AS regular_count
        FROM meal_logs m
        LEFT JOIN students s ON m.student_id = s.student_id
        WHERE m.meal_date LIKE ? AND m.status = 'GRANTED'
    """, (f"{month_prefix}%",)).fetchone()

    total_students = cur.execute("SELECT COUNT(*) AS c FROM students").fetchone()["c"]
    total_clinic_today = cur.execute(
        "SELECT COUNT(*) AS c FROM clinic_logs WHERE visit_date = ?", (day_str,)
    ).fetchone()["c"]

    conn.close()

    return jsonify({
        "reference_date": day_str,
        "total_registered_students": total_students,
        "clinic_visits_today": total_clinic_today,
        "daily": {
            "date": day_str,
            "unique_students": daily_row["unique_students"] or 0,
            "total_meals": daily_row["total_meals"] or 0,
            "fasting_meals": daily_row["fasting_count"] or 0,
            "regular_meals": daily_row["regular_count"] or 0,
            "by_session": [dict(r) for r in daily_by_session]
        },
        "weekly": {
            "from": week_start,
            "to": week_end,
            "unique_students": weekly_row["unique_students"] or 0,
            "total_meals": weekly_row["total_meals"] or 0,
            "fasting_meals": weekly_row["fasting_count"] or 0,
            "regular_meals": weekly_row["regular_count"] or 0,
            "by_day": [dict(r) for r in weekly_by_day]
        },
        "monthly": {
            "month": month_prefix,
            "unique_students": monthly_row["unique_students"] or 0,
            "total_meals": monthly_row["total_meals"] or 0,
            "fasting_meals": monthly_row["fasting_count"] or 0,
            "regular_meals": monthly_row["regular_count"] or 0
        }
    }), 200


if __name__ == "__main__":
    init_db()
    app.run(host="0.0.0.0", port=5000, debug=True)