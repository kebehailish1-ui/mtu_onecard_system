import sqlite3
from datetime import datetime
from flask import Flask, jsonify, request, render_template

app = Flask(__name__)
DB_NAME = "mtu_system.db"


def get_db_connection():
    conn = sqlite3.connect(DB_NAME)
    conn.row_factory = sqlite3.Row
    return conn


def init_db():
    conn = get_db_connection()
    cursor = conn.cursor()

    # Unified One-Card students table (Cafe, Dormitory, Library, Clearance)
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS students (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            student_id TEXT UNIQUE NOT NULL,
            full_name TEXT NOT NULL,
            department TEXT NOT NULL,
            batch_year TEXT NOT NULL,
            dorm_block TEXT DEFAULT 'Block 50',
            dorm_room TEXT DEFAULT 'Room 101',
            meal_type TEXT DEFAULT 'Regular',        -- 'Fasting' or 'Regular'
            library_status TEXT DEFAULT 'Cleared',   -- 'Cleared' or 'Pending'
            clearance_status TEXT DEFAULT 'Pending', -- 'Cleared' or 'Pending'
            print_allowed INTEGER DEFAULT 0,        -- 0 = Blocked, 1 = Allowed
            qr_token TEXT UNIQUE NOT NULL
        )
    """)

    # Cafeteria meal logs (prevents double-eating per date & meal_session)
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS meal_logs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            student_id TEXT NOT NULL,
            meal_date TEXT NOT NULL,
            meal_session TEXT NOT NULL,             -- 'Breakfast', 'Lunch', 'Dinner'
            status TEXT NOT NULL,                   -- 'GRANTED'
            scanned_at TEXT NOT NULL,
            UNIQUE(student_id, meal_date, meal_session)
        )
    """)

    # Seed sample students if table is empty
    cursor.execute("SELECT COUNT(*) AS cnt FROM students")
    if cursor.fetchone()["cnt"] == 0:
        sample_students = [
            ("MTUUR/8751/17", "George Kebede", "Computer Science", "3rd Year", "Block 50", "Room 12", "Fasting", "Cleared", "Cleared", 0, "QR-MTU-8751-17"),
            ("MTUUR/8768/17", "Ranbo Lemita", "Computer Science", "3rd Year", "Block 50", "Room 14", "Regular", "Pending", "Pending", 0, "QR-MTU-8768-17"),
            ("MTUUR/8925/17", "Bereket Jegnaw", "Computer Science", "3rd Year", "Block 52", "Room 08", "Fasting", "Cleared", "Cleared", 0, "QR-MTU-8925-17"),
        ]
        cursor.executemany("""
            INSERT INTO students (
                student_id, full_name, department, batch_year,
                dorm_block, dorm_room, meal_type, library_status,
                clearance_status, print_allowed, qr_token
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """, sample_students)

    conn.commit()
    conn.close()


@app.route("/")
def home():
    return render_template("student_id.html")


@app.route("/api/student/<student_id>", methods=["GET"])
def get_student(student_id):
    conn = get_db_connection()
    student = conn.execute(
        "SELECT * FROM students WHERE student_id = ?", (student_id,)
    ).fetchone()
    conn.close()

    if not student:
        return jsonify({"error": "Student not found"}), 404

    return jsonify(dict(student)), 200


@app.route("/api/scan_cafe/", methods=["POST"])
def scan_cafe():
    data = request.get_json(silent=True) or {}
    qr_token = data.get("qr_token")
    meal_session = data.get("meal_session", "Lunch")
    today = datetime.now().strftime("%Y-%m-%d")
    now_time = datetime.now().strftime("%H:%M:%S")

    if not qr_token:
        return jsonify({"status": "ERROR", "message": "qr_token is required"}), 400

    conn = get_db_connection()
    student = conn.execute(
        "SELECT * FROM students WHERE qr_token = ?", (qr_token,)
    ).fetchone()

    if not student:
        conn.close()
        return jsonify({"status": "DENIED", "reason": "INVALID_QR"}), 404

    existing = conn.execute("""
        SELECT * FROM meal_logs
        WHERE student_id = ? AND meal_date = ? AND meal_session = ?
    """, (student["student_id"], today, meal_session)).fetchone()

    if existing:
        conn.close()
        return jsonify({
            "status": "ALREADY_EATEN",
            "color": "RED",
            "student_id": student["student_id"],
            "full_name": student["full_name"],
            "meal_session": meal_session,
            "message": f"Already eaten {meal_session} today."
        }), 409

    conn.execute("""
        INSERT INTO meal_logs (student_id, meal_date, meal_session, status, scanned_at)
        VALUES (?, ?, ?, 'GRANTED', ?)
    """, (student["student_id"], today, meal_session, now_time))
    conn.commit()
    conn.close()

    return jsonify({
        "status": "GRANTED",
        "color": "GREEN",
        "student_id": student["student_id"],
        "full_name": student["full_name"],
        "meal_type": student["meal_type"],
        "meal_session": meal_session,
        "message": f"Access granted ({student['meal_type']} menu)."
    }), 200


if __name__ == "__main__":
    init_db()
    app.run(host="0.0.0.0", port=5000, debug=True)