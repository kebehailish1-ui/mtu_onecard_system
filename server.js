const express = require("express");
const cors = require("cors");
const path = require("path");
const fs = require("fs");
const sqlite3 = require("sqlite3").verbose();

const app = express();
const PORT = process.env.PORT || 5000;

app.use(cors());
app.use(express.json());

const dataDir = path.join(__dirname, "data");
if (!fs.existsSync(dataDir)) {
  fs.mkdirSync(dataDir, { recursive: true });
}
const dbPath = path.join(dataDir, "mtu_onecard.db");
const rawDb = new sqlite3.Database(dbPath);

// Promise helpers for SQLite
const db = {
  run(sql, params = []) {
    return new Promise((resolve, reject) => {
      rawDb.run(sql, params, function (err) {
        if (err) reject(err);
        else resolve({ lastID: this.lastID, changes: this.changes });
      });
    });
  },
  get(sql, params = []) {
    return new Promise((resolve, reject) => {
      rawDb.get(sql, params, (err, row) => {
        if (err) reject(err);
        else resolve(row);
      });
    });
  },
  all(sql, params = []) {
    return new Promise((resolve, reject) => {
      rawDb.all(sql, params, (err, rows) => {
        if (err) reject(err);
        else resolve(rows);
      });
    });
  },
};

// Business Rules Helpers
function computePrintAllowed({ clearance_status, library_status, clinic_status, card_status }) {
  const isCleared = String(clearance_status || "").toLowerCase() === "cleared";
  const isLibOk = String(library_status || "").toLowerCase() === "cleared";
  const isClinicOk = ["active", "cleared"].includes(String(clinic_status || "").toLowerCase());
  const isCardActive = String(card_status || "active").toLowerCase() === "active";
  return isCleared && isLibOk && isClinicOk && isCardActive ? 1 : 0;
}

function getCurrentMealType() {
  const hour = new Date().getHours();
  if (hour >= 6 && hour < 10) return "Breakfast";
  if (hour >= 11 && hour < 15) return "Lunch";
  if (hour >= 17 && hour < 21) return "Dinner";
  return "Late/Snack";
}

// Initialize Schema & Seed Data
async function initDatabase() {
  await db.run(`
    CREATE TABLE IF NOT EXISTS students (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      student_id TEXT UNIQUE NOT NULL,
      qr_token TEXT UNIQUE NOT NULL,
      full_name TEXT NOT NULL,
      department TEXT NOT NULL,
      year_level TEXT NOT NULL,
      dorm_block TEXT DEFAULT 'Unassigned',
      dorm_room TEXT DEFAULT 'Unassigned',
      meal_preference TEXT DEFAULT 'Regular',
      clinic_status TEXT DEFAULT 'Active',
      library_status TEXT DEFAULT 'Cleared',
      clearance_status TEXT DEFAULT 'Pending',
      card_status TEXT DEFAULT 'Active',
      block_reason TEXT DEFAULT '',
      print_allowed INTEGER DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);

  await db.run(`
    CREATE TABLE IF NOT EXISTS system_settings (
      setting_key TEXT PRIMARY KEY,
      setting_value TEXT NOT NULL
    )
  `);

  await db.run(`
    CREATE TABLE IF NOT EXISTS staff_users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE NOT NULL,
      pin TEXT NOT NULL,
      role TEXT NOT NULL,
      full_name TEXT NOT NULL,
      token TEXT UNIQUE NOT NULL
    )
  `);

  await db.run(`
    CREATE TABLE IF NOT EXISTS cafe_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      student_id TEXT NOT NULL,
      meal_type TEXT NOT NULL,
      served_menu TEXT NOT NULL,
      scanned_by TEXT DEFAULT 'cafe',
      scanned_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);

  await db.run(`
    CREATE TABLE IF NOT EXISTS clinic_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      student_id TEXT NOT NULL,
      visit_reason TEXT NOT NULL,
      prescription_notes TEXT DEFAULT '',
      treated_by TEXT DEFAULT 'clinic',
      visited_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);

  await db.run(`
    CREATE TABLE IF NOT EXISTS library_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      student_id TEXT NOT NULL,
      action_type TEXT NOT NULL,
      book_title TEXT NOT NULL,
      processed_by TEXT DEFAULT 'library',
      logged_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);

  await db.run(`
    CREATE TABLE IF NOT EXISTS gate_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      student_id TEXT NOT NULL,
      gate_name TEXT NOT NULL,
      direction TEXT DEFAULT 'ENTRY',
      checked_by TEXT DEFAULT 'gate',
      logged_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);

  // Seed Default Settings
  await db.run(
    `INSERT OR IGNORE INTO system_settings (setting_key, setting_value) VALUES ('fasting_season_active', 'true')`
  );

  // Seed Distinct Staff Roles
  const staffSeeds = [
    ["admin", "1234", "Admin", "Super Administrator", "tok-admin-mtu-2026"],
    ["dorm", "6666", "Dorm_Admin", "Dormitory Proctor Office", "tok-dorm-mtu-2026"],
    ["clearance", "7777", "Clearance_Admin", "Registrar & Clearance Office", "tok-clearance-mtu-2026"],
    ["cafe", "2222", "Cafe_Staff", "Main Cafeteria Operator", "tok-cafe-mtu-2026"],
    ["clinic", "3333", "Clinic_Staff", "Student Clinic Nurse", "tok-clinic-mtu-2026"],
    ["library", "4444", "Library_Staff", "Central Library Desk", "tok-library-mtu-2026"],
    ["gate", "5555", "Gate_Staff", "Main Gate Security", "tok-gate-mtu-2026"],
  ];

  for (const [username, pin, role, full_name, token] of staffSeeds) {
    await db.run(
      `INSERT OR IGNORE INTO staff_users (username, pin, role, full_name, token) VALUES (?, ?, ?, ?, ?)`,
      [username, pin, role, full_name, token]
    );
  }

  // Seed Demo Students
  const demoStudents = [
    [
      "MTUUR/8751/17",
      "QR-MTU-8751-17",
      "Hailegeorgis Kebede",
      "Computer Science",
      "3rd Year",
      "Block-12",
      "Room-204",
      "Fasting",
      "Active",
      "Cleared",
      "Cleared",
      "Active",
      "",
      1,
    ],
    [
      "MTUUR/8768/17",
      "QR-MTU-8768-17",
      "Ranbo Lemita",
      "Computer Science",
      "3rd Year",
      "Block-12",
      "Room-205",
      "Regular",
      "Active",
      "Cleared",
      "Cleared",
      "Active",
      "",
      1,
    ],
    [
      "MTUUR/8925/17",
      "QR-MTU-8925-17",
      "Bereket Jegnaw",
      "Computer Science",
      "3rd Year",
      "Block-14",
      "Room-108",
      "Fasting",
      "Active",
      "Pending",
      "Pending",
      "Active",
      "",
      0,
    ],
  ];

  for (const s of demoStudents) {
    await db.run(
      `INSERT OR IGNORE INTO students (
        student_id, qr_token, full_name, department, year_level,
        dorm_block, dorm_room, meal_preference, clinic_status,
        library_status, clearance_status, card_status, block_reason, print_allowed
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      s
    );
  }
}

// Role Authorization Middleware
function authorizeRoles(allowedRoles = []) {
  return async (req, res, next) => {
    try {
      const authHeader = req.headers.authorization || "";
      if (!authHeader.startsWith("Bearer ")) {
        return res.status(401).json({ error: "Missing Bearer token in Authorization header" });
      }
      const token = authHeader.slice(7).trim();
      const staff = await db.get(`SELECT * FROM staff_users WHERE token = ?`, [token]);
      if (!staff) {
        return res.status(401).json({ error: "Invalid or expired staff token" });
      }
      if (allowedRoles.length > 0 && !allowedRoles.includes(staff.role)) {
        return res.status(403).json({
          error: `Role '${staff.role}' is not authorized for this action`,
          required_roles: allowedRoles,
        });
      }
      req.staff = staff;
      next();
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  };
}

// Helper to find student by student_id or qr_token
async function findStudentByIdentifier(identifier) {
  const clean = decodeURIComponent(String(identifier || "")).trim();
  return db.get(
    `SELECT * FROM students WHERE UPPER(student_id) = UPPER(?) OR UPPER(qr_token) = UPPER(?)`,
    [clean, clean]
  );
}

// ==================== ROUTES ====================

// 1. Health Check
app.get("/api/health", (req, res) => {
  res.json({
    status: "OK",
    service: "MTU One-Card Unified Backend (Role-Separated)",
    timestamp: new Date().toISOString(),
  });
});

// 2. Staff Login (Returns role & token)
app.post("/api/auth/login", async (req, res) => {
  try {
    const { username, pin } = req.body || {};
    if (!username || !pin) {
      return res.status(400).json({ error: "username and pin are required" });
    }
    const staff = await db.get(
      `SELECT username, role, full_name, token FROM staff_users WHERE LOWER(username) = LOWER(?) AND pin = ?`,
      [String(username).trim(), String(pin).trim()]
    );
    if (!staff) {
      return res.status(401).json({ error: "Invalid username or PIN" });
    }
    res.json({
      message: "Login successful",
      ...staff,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 3. Get All Students (Supports ?search= and ?card_status= filters)
app.get("/api/students", async (req, res) => {
  try {
    const search = String(req.query.search || "").trim().toLowerCase();
    const cardStatus = String(req.query.card_status || "").trim();

    let students = await db.all(`SELECT * FROM students ORDER BY id ASC`);

    if (cardStatus) {
      students = students.filter(
        (s) => String(s.card_status || "").toLowerCase() === cardStatus.toLowerCase()
      );
    }

    if (search) {
      students = students.filter(
        (s) =>
          String(s.student_id || "").toLowerCase().includes(search) ||
          String(s.full_name || "").toLowerCase().includes(search) ||
          String(s.department || "").toLowerCase().includes(search) ||
          String(s.dorm_block || "").toLowerCase().includes(search)
      );
    }

    res.json({
      count: students.length,
      students,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 4. Offline Cache Sync
app.get("/api/students/offline_cache", async (req, res) => {
  try {
    const students = await db.all(`SELECT * FROM students ORDER BY id ASC`);
    res.json({
      synced_at: new Date().toISOString(),
      total: students.length,
      students,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 5. Register Student (Admin or Clearance_Admin)
app.post("/api/students", authorizeRoles(["Admin", "Clearance_Admin"]), async (req, res) => {
  try {
    const {
      student_id,
      full_name,
      department,
      year_level,
      dorm_block = "Unassigned",
      dorm_room = "Unassigned",
      meal_preference = "Regular",
      clinic_status = "Active",
      library_status = "Cleared",
      clearance_status = "Pending",
      card_status = "Active",
      block_reason = "",
    } = req.body || {};

    if (!student_id || !full_name || !department || !year_level) {
      return res.status(400).json({
        error: "student_id, full_name, department, and year_level are required",
      });
    }

    const cleanId = String(student_id).trim().toUpperCase();
    const qr_token = `QR-${cleanId.replace(/\//g, "-")}`;
    const print_allowed = computePrintAllowed({
      clearance_status,
      library_status,
      clinic_status,
      card_status,
    });

    await db.run(
      `INSERT INTO students (
        student_id, qr_token, full_name, department, year_level,
        dorm_block, dorm_room, meal_preference, clinic_status,
        library_status, clearance_status, card_status, block_reason, print_allowed
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        cleanId,
        qr_token,
        full_name,
        department,
        year_level,
        dorm_block,
        dorm_room,
        meal_preference,
        clinic_status,
        library_status,
        clearance_status,
        card_status,
        block_reason,
        print_allowed,
      ]
    );

    const created = await findStudentByIdentifier(cleanId);
    res.status(201).json({
      message: "Student registered successfully",
      updated_by: req.staff.username,
      student: created,
    });
  } catch (err) {
    if (String(err.message).includes("UNIQUE")) {
      return res.status(409).json({ error: "Student ID or QR token already exists" });
    }
    res.status(500).json({ error: err.message });
  }
});

// 6. Get Single Student Profile (Supports slashes like /api/student/MTUUR/8751/17)
app.get(/^\/api\/student\/(.+)$/, async (req, res, next) => {
  const rawPath = req.params[0];
  if (rawPath.endsWith("/activity")) return next();
  try {
    const student = await findStudentByIdentifier(rawPath);
    if (!student) {
      return res.status(404).json({ error: "Student not found" });
    }
    res.json(student);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 7. Get Student Unified Activity Timeline
app.get(/^\/api\/student\/(.+)\/activity$/, async (req, res) => {
  try {
    const student = await findStudentByIdentifier(req.params[0]);
    if (!student) {
      return res.status(404).json({ error: "Student not found" });
    }

    const [cafe, clinic, library, gate] = await Promise.all([
      db.all(`SELECT * FROM cafe_logs WHERE student_id = ? ORDER BY id DESC LIMIT 20`, [student.student_id]),
      db.all(`SELECT * FROM clinic_logs WHERE student_id = ? ORDER BY id DESC LIMIT 20`, [student.student_id]),
      db.all(`SELECT * FROM library_logs WHERE student_id = ? ORDER BY id DESC LIMIT 20`, [student.student_id]),
      db.all(`SELECT * FROM gate_logs WHERE student_id = ? ORDER BY id DESC LIMIT 20`, [student.student_id]),
    ]);

    res.json({
      student_id: student.student_id,
      full_name: student.full_name,
      card_status: student.card_status,
      dorm_block: student.dorm_block,
      dorm_room: student.dorm_room,
      clearance_status: student.clearance_status,
      library_status: student.library_status,
      clinic_status: student.clinic_status,
      print_allowed: student.print_allowed,
      activity: {
        cafe_logs: cafe,
        clinic_logs: clinic,
        library_logs: library,
        gate_logs: gate,
      },
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 8. Dormitory Assignment Update (Dorm_Admin or Admin ONLY)
app.post("/api/dorm/update", authorizeRoles(["Dorm_Admin", "Admin"]), async (req, res) => {
  try {
    const { student_id, dorm_block, dorm_room } = req.body || {};
    if (!student_id || !dorm_block || !dorm_room) {
      return res.status(400).json({
        error: "student_id, dorm_block, and dorm_room are required",
      });
    }

    const student = await findStudentByIdentifier(student_id);
    if (!student) {
      return res.status(404).json({ error: "Student not found" });
    }

    await db.run(
      `UPDATE students SET dorm_block = ?, dorm_room = ? WHERE student_id = ?`,
      [String(dorm_block).trim(), String(dorm_room).trim(), student.student_id]
    );

    const updated = await findStudentByIdentifier(student.student_id);
    res.json({
      message: "Dormitory assignment updated",
      updated_by: `${req.staff.full_name} (${req.staff.role})`,
      student: updated,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 9. Clearance & Card Block/Unblock Update (Clearance_Admin or Admin ONLY)
app.post("/api/clearance/update", authorizeRoles(["Clearance_Admin", "Admin"]), async (req, res) => {
  try {
    const {
      student_id,
      clearance_status,
      library_status,
      clinic_status,
      card_status,
      block_reason,
    } = req.body || {};

    if (!student_id) {
      return res.status(400).json({ error: "student_id is required" });
    }

    const student = await findStudentByIdentifier(student_id);
    if (!student) {
      return res.status(404).json({ error: "Student not found" });
    }

    const nextClearance = clearance_status ?? student.clearance_status;
    const nextLibrary = library_status ?? student.library_status;
    const nextClinic = clinic_status ?? student.clinic_status;
    const nextCardStatus = card_status ?? student.card_status;
    const nextBlockReason =
      String(nextCardStatus).toLowerCase() === "active"
        ? ""
        : block_reason ?? student.block_reason;

    const nextPrintAllowed = computePrintAllowed({
      clearance_status: nextClearance,
      library_status: nextLibrary,
      clinic_status: nextClinic,
      card_status: nextCardStatus,
    });

    await db.run(
      `UPDATE students SET
        clearance_status = ?,
        library_status = ?,
        clinic_status = ?,
        card_status = ?,
        block_reason = ?,
        print_allowed = ?
      WHERE student_id = ?`,
      [
        nextClearance,
        nextLibrary,
        nextClinic,
        nextCardStatus,
        nextBlockReason,
        nextPrintAllowed,
        student.student_id,
      ]
    );

    const updated = await findStudentByIdentifier(student.student_id);
    res.json({
      message: "Clearance and card status updated",
      updated_by: `${req.staff.full_name} (${req.staff.role})`,
      student: updated,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 10. Cafeteria Scan (Cafe_Staff or Admin)
app.post("/api/scan_cafe/", authorizeRoles(["Cafe_Staff", "Admin"]), async (req, res) => {
  try {
    const { student_id, meal_type } = req.body || {};
    if (!student_id) {
      return res.status(400).json({ error: "student_id or qr_token is required" });
    }

    const student = await findStudentByIdentifier(student_id);
    if (!student) {
      return res.status(404).json({ status: "DENIED", reason: "STUDENT_NOT_FOUND" });
    }

    if (String(student.card_status).toLowerCase() === "blocked") {
      return res.status(403).json({
        status: "DENIED",
        reason: "CARD_BLOCKED",
        block_reason: student.block_reason || "Card suspended by administration",
        student_id: student.student_id,
        full_name: student.full_name,
      });
    }

    const activeMeal = meal_type || getCurrentMealType();
    const alreadyServed = await db.get(
      `SELECT * FROM cafe_logs WHERE student_id = ? AND meal_type = ? AND DATE(scanned_at) = DATE('now')`,
      [student.student_id, activeMeal]
    );

    if (alreadyServed) {
      return res.status(409).json({
        status: "DENIED",
        reason: "ALREADY_SERVED",
        meal_type: activeMeal,
        scanned_at: alreadyServed.scanned_at,
        student_id: student.student_id,
        full_name: student.full_name,
      });
    }

    const fastingRow = await db.get(
      `SELECT setting_value FROM system_settings WHERE setting_key = 'fasting_season_active'`
    );
    const fastingActive = fastingRow?.setting_value === "true";
    const servedMenu =
      fastingActive && String(student.meal_preference).toLowerCase() === "fasting"
        ? "Fasting"
        : "Regular";

    await db.run(
      `INSERT INTO cafe_logs (student_id, meal_type, served_menu, scanned_by) VALUES (?, ?, ?, ?)`,
      [student.student_id, activeMeal, servedMenu, req.staff.username]
    );

    res.json({
      status: "APPROVED",
      student_id: student.student_id,
      full_name: student.full_name,
      meal_type: activeMeal,
      served_menu: servedMenu,
      fasting_season_active: fastingActive,
      scanned_by: req.staff.username,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 11. Clinic Scan (Clinic_Staff or Admin)
app.post("/api/scan_clinic/", authorizeRoles(["Clinic_Staff", "Admin"]), async (req, res) => {
  try {
    const { student_id, visit_reason, prescription_notes = "" } = req.body || {};
    if (!student_id || !visit_reason) {
      return res.status(400).json({ error: "student_id and visit_reason are required" });
    }

    const student = await findStudentByIdentifier(student_id);
    if (!student) {
      return res.status(404).json({ status: "DENIED", reason: "STUDENT_NOT_FOUND" });
    }

    if (String(student.card_status).toLowerCase() === "blocked") {
      return res.status(403).json({
        status: "DENIED",
        reason: "CARD_BLOCKED",
        block_reason: student.block_reason || "Card suspended",
        student_id: student.student_id,
      });
    }

    await db.run(
      `INSERT INTO clinic_logs (student_id, visit_reason, prescription_notes, treated_by) VALUES (?, ?, ?, ?)`,
      [student.student_id, visit_reason, prescription_notes, req.staff.username]
    );

    res.json({
      status: "APPROVED",
      student_id: student.student_id,
      full_name: student.full_name,
      clinic_status: student.clinic_status,
      visit_reason,
      prescription_notes,
      treated_by: req.staff.username,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 12. Library Scan (Library_Staff or Admin)
app.post("/api/scan_library/", authorizeRoles(["Library_Staff", "Admin"]), async (req, res) => {
  try {
    const { student_id, action_type, book_title } = req.body || {};
    if (!student_id || !action_type || !book_title) {
      return res.status(400).json({
        error: "student_id, action_type (BORROW or RETURN), and book_title are required",
      });
    }

    const action = String(action_type).trim().toUpperCase();
    if (!["BORROW", "RETURN"].includes(action)) {
      return res.status(400).json({ error: "action_type must be BORROW or RETURN" });
    }

    const student = await findStudentByIdentifier(student_id);
    if (!student) {
      return res.status(404).json({ status: "DENIED", reason: "STUDENT_NOT_FOUND" });
    }

    if (String(student.card_status).toLowerCase() === "blocked") {
      return res.status(403).json({
        status: "DENIED",
        reason: "CARD_BLOCKED",
        block_reason: student.block_reason || "Card suspended",
        student_id: student.student_id,
      });
    }

    const nextLibraryStatus = action === "BORROW" ? "Pending" : "Cleared";
    const nextPrintAllowed = computePrintAllowed({
      clearance_status: student.clearance_status,
      library_status: nextLibraryStatus,
      clinic_status: student.clinic_status,
      card_status: student.card_status,
    });

    await db.run(
      `INSERT INTO library_logs (student_id, action_type, book_title, processed_by) VALUES (?, ?, ?, ?)`,
      [student.student_id, action, book_title, req.staff.username]
    );

    await db.run(
      `UPDATE students SET library_status = ?, print_allowed = ? WHERE student_id = ?`,
      [nextLibraryStatus, nextPrintAllowed, student.student_id]
    );

    res.json({
      status: "APPROVED",
      student_id: student.student_id,
      full_name: student.full_name,
      action_type: action,
      book_title,
      library_status: nextLibraryStatus,
      print_allowed: nextPrintAllowed,
      processed_by: req.staff.username,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 13. Security Gate Scan (Gate_Staff or Admin)
app.post("/api/scan_gate/", authorizeRoles(["Gate_Staff", "Admin"]), async (req, res) => {
  try {
    const { student_id, gate_name = "Main Gate", direction = "ENTRY" } = req.body || {};
    if (!student_id) {
      return res.status(400).json({ error: "student_id or qr_token is required" });
    }

    const student = await findStudentByIdentifier(student_id);
    if (!student) {
      return res.status(404).json({ status: "DENIED", reason: "STUDENT_NOT_FOUND" });
    }

    if (String(student.card_status).toLowerCase() === "blocked") {
      return res.status(403).json({
        status: "DENIED",
        reason: "CARD_BLOCKED",
        block_reason: student.block_reason || "Card suspended",
        student_id: student.student_id,
        full_name: student.full_name,
      });
    }

    await db.run(
      `INSERT INTO gate_logs (student_id, gate_name, direction, checked_by) VALUES (?, ?, ?, ?)`,
      [student.student_id, gate_name, String(direction).toUpperCase(), req.staff.username]
    );

    res.json({
      status: "APPROVED",
      student_id: student.student_id,
      full_name: student.full_name,
      department: student.department,
      dorm_block: student.dorm_block,
      dorm_room: student.dorm_room,
      gate_name,
      direction: String(direction).toUpperCase(),
      checked_by: req.staff.username,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 14. Cafeteria Summary Analytics
app.get("/api/cafe/summary", async (req, res) => {
  try {
    const [todayRows, weekRows, monthRows] = await Promise.all([
      db.all(
        `SELECT meal_type, served_menu, COUNT(*) as count FROM cafe_logs WHERE DATE(scanned_at) = DATE('now') GROUP BY meal_type, served_menu`
      ),
      db.all(
        `SELECT meal_type, served_menu, COUNT(*) as count FROM cafe_logs WHERE DATE(scanned_at) >= DATE('now', '-7 days') GROUP BY meal_type, served_menu`
      ),
      db.all(
        `SELECT meal_type, served_menu, COUNT(*) as count FROM cafe_logs WHERE DATE(scanned_at) >= DATE('now', '-30 days') GROUP BY meal_type, served_menu`
      ),
    ]);

    res.json({
      today: todayRows,
      last_7_days: weekRows,
      last_30_days: monthRows,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 15. Fasting Season Toggle (Admin ONLY)
app.get("/api/fasting-season", async (req, res) => {
  try {
    const row = await db.get(
      `SELECT setting_value FROM system_settings WHERE setting_key = 'fasting_season_active'`
    );
    res.json({ fasting_season_active: row?.setting_value === "true" });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post("/api/fasting-season", authorizeRoles(["Admin"]), async (req, res) => {
  try {
    const active = Boolean(req.body?.fasting_season_active);
    await db.run(
      `INSERT INTO system_settings (setting_key, setting_value) VALUES ('fasting_season_active', ?)
       ON CONFLICT(setting_key) DO UPDATE SET setting_value = excluded.setting_value`,
      [active ? "true" : "false"]
    );
    res.json({
      message: "Fasting season updated",
      fasting_season_active: active,
      updated_by: req.staff.username,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Start Server
initDatabase()
  .then(() => {
    app.listen(PORT, "0.0.0.0", () => {
      console.log(`MTU One-Card Role-Separated API running on http://0.0.0.0:${PORT}`);
      console.log(`SQLite database stored at: ${dbPath}`);
    });
  })
  .catch((err) => {
    console.error("Failed to initialize database:", err);
    process.exit(1);
  });