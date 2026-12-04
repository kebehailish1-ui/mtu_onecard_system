
const express = require("express");
const cors = require("cors");
const path = require("path");
const sqlite3 = require("sqlite3");
const { open } = require("sqlite");

const app = express();
const PORT = process.env.PORT || 5000;
const DB_PATH = path.join(__dirname, "mtu_onecard.db");

app.use(cors());
app.use(express.json());

let db;

function getTodayDate() {
  return new Date().toISOString().slice(0, 10); // YYYY-MM-DD
}

function getNowTime() {
  return new Date().toTimeString().slice(0, 8); // HH:MM:SS
}

function detectMealSession() {
  const hour = new Date().getHours();
  if (hour >= 6 && hour < 11) return "Breakfast";
  if (hour >= 11 && hour < 16) return "Lunch";
  return "Normal";
}

function computePrintAllowed(clearanceStatus, libraryStatus, clinicStatus) {
  const cOk = String(clearanceStatus || "").toLowerCase() === "cleared";
  const lOk = String(libraryStatus || "").toLowerCase() === "cleared";
  const clOk = ["active", "cleared"].includes(String(clinicStatus || "").toLowerCase());
  return cOk && lOk && clOk ? 1 : 0;
}

async function ensureColumn(tableName, columnName, columnDef) {
  const cols = await db.all(`PRAGMA table_info(${tableName})`);
  const exists = cols.some((c) => c.name === columnName);
  if (!exists) {
    await db.exec(`ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${columnDef}`);
  }
}

async function initDatabase() {
  db = await open({
    filename: DB_PATH,
    driver: sqlite3.Database,
  });

  await db.exec(`
    CREATE TABLE IF NOT EXISTS students (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      student_id TEXT UNIQUE NOT NULL,
      full_name TEXT NOT NULL,
      department TEXT DEFAULT 'Computer Science',
      batch_year TEXT DEFAULT '3rd Year',
      dorm_block TEXT DEFAULT 'Block 50',
      dorm_room TEXT DEFAULT 'Room 12',
      meal_type TEXT DEFAULT 'Regular',
      qr_token TEXT UNIQUE NOT NULL,
      clearance_status TEXT DEFAULT 'Pending',
      library_status TEXT DEFAULT 'Pending',
      clinic_status TEXT DEFAULT 'Active',
      print_allowed INTEGER DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS meal_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      student_id TEXT NOT NULL,
      meal_date TEXT NOT NULL,
      meal_session TEXT NOT NULL,
      meal_type TEXT DEFAULT 'Regular',
      scanned_at TEXT NOT NULL,
      UNIQUE(student_id, meal_date, meal_session)
    );

    CREATE TABLE IF NOT EXISTS clinic_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      student_id TEXT NOT NULL,
      visit_date TEXT NOT NULL,
      visited_at TEXT NOT NULL,
      reason TEXT DEFAULT 'General Checkup'
    );

    CREATE TABLE IF NOT EXISTS system_settings (
      setting_key TEXT PRIMARY KEY,
      setting_value TEXT NOT NULL
    );
  `);

  // Safe auto-migration for existing SQLite databases
  await ensureColumn("students", "department", "TEXT DEFAULT 'Computer Science'");
  await ensureColumn("students", "batch_year", "TEXT DEFAULT '3rd Year'");
  await ensureColumn("students", "dorm_block", "TEXT DEFAULT 'Block 50'");
  await ensureColumn("students", "dorm_room", "TEXT DEFAULT 'Room 12'");
  await ensureColumn("students", "meal_type", "TEXT DEFAULT 'Regular'");
  await ensureColumn("students", "clearance_status", "TEXT DEFAULT 'Pending'");
  await ensureColumn("students", "library_status", "TEXT DEFAULT 'Pending'");
  await ensureColumn("students", "clinic_status", "TEXT DEFAULT 'Active'");
  await ensureColumn("students", "print_allowed", "INTEGER DEFAULT 0");

  await db.run(
    `INSERT OR IGNORE INTO system_settings (setting_key, setting_value) VALUES ('fasting_season_active', 'true')`
  );

  // Seed initial sample students if table is empty
  const row = await db.get(`SELECT COUNT(*) AS count FROM students`);
  if (row.count === 0) {
    const sampleStudents = [
      [
        "MTUUR/8751/17",
        "George Kebede",
        "Computer Science",
        "3rd Year",
        "Block 50",
        "Room 12",
        "Fasting",
        "QR-MTU-8751-17",
        "Cleared",
        "Cleared",
        "Active",
        0,
      ],
      [
        "MTUUR/8768/17",
        "Ranbo Lemita",
        "Computer Science",
        "3rd Year",
        "Block 51",
        "Room 04",
        "Regular",
        "QR-MTU-8768-17",
        "Cleared",
        "Cleared",
        "Active",
        1,
      ],
      [
        "MTUUR/8790/17",
        "Bereket Jegnaw",
        "Computer Science",
        "3rd Year",
        "Block 52",
        "Room 08",
        "Fasting",
        "QR-MTU-8790-17",
        "Pending",
        "Pending",
        "Active",
        0,
      ],
    ];

    for (const s of sampleStudents) {
      await db.run(
        `INSERT INTO students (
          student_id, full_name, department, batch_year, dorm_block, dorm_room,
          meal_type, qr_token, clearance_status, library_status, clinic_status, print_allowed
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        s
      );
    }
  }
}

async function findStudentByIdentifier(identifier) {
  if (!identifier) return null;
  const clean = String(identifier).trim();
  return db.get(
    `SELECT * FROM students WHERE student_id = ? OR qr_token = ?`,
    [clean, clean]
  );
}

// 1. Health Check
app.get("/api/health", (req, res) => {
  res.json({
    status: "ONLINE",
    service: "MTU One-Card Node.js Backend",
    timestamp: new Date().toISOString(),
    current_session: detectMealSession(),
  });
});

// 2. Get Single Student Profile + Recent Cafe & Clinic History
app.get("/api/student/*", async (req, res) => {
  try {
    const studentId = req.params[0];
    const student = await findStudentByIdentifier(studentId);
    if (!student) {
      return res.status(404).json({ error: "Student not found" });
    }

    const recentMeals = await db.all(
      `SELECT meal_date, meal_session, meal_type, scanned_at
       FROM meal_logs WHERE student_id = ? ORDER BY id DESC LIMIT 10`,
      [student.student_id]
    );

    const recentClinicVisits = await db.all(
      `SELECT visit_date, visited_at, reason
       FROM clinic_logs WHERE student_id = ? ORDER BY id DESC LIMIT 10`,
      [student.student_id]
    );

    res.json({
      ...student,
      recent_meals: recentMeals,
      recent_clinic_visits: recentClinicVisits,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 3. Register / Add Student (for Admin Dashboard)
app.post("/api/students", async (req, res) => {
  try {
    const {
      student_id,
      full_name,
      department = "Computer Science",
      batch_year = "3rd Year",
      dorm_block = "Block 50",
      dorm_room = "Room 12",
      meal_type = "Regular",
      qr_token,
      clearance_status = "Pending",
      library_status = "Pending",
      clinic_status = "Active",
    } = req.body || {};

    if (!student_id || !full_name) {
      return res.status(400).json({ error: "student_id and full_name are required" });
    }

    const generatedQr =
      qr_token || `QR-MTU-${String(student_id).replace(/[^a-zA-Z0-9]/g, "-")}`;
    const printAllowed = computePrintAllowed(
      clearance_status,
      library_status,
      clinic_status
    );

    await db.run(
      `INSERT INTO students (
        student_id, full_name, department, batch_year, dorm_block, dorm_room,
        meal_type, qr_token, clearance_status, library_status, clinic_status, print_allowed
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        student_id.trim(),
        full_name.trim(),
        department,
        batch_year,
        dorm_block,
        dorm_room,
        meal_type,
        generatedQr,
        clearance_status,
        library_status,
        clinic_status,
        printAllowed,
      ]
    );

    const created = await findStudentByIdentifier(student_id);
    res.status(201).json({ message: "Student registered", student: created });
  } catch (err) {
    if (String(err.message).includes("UNIQUE")) {
      return res.status(409).json({ error: "Student ID or QR token already exists" });
    }
    res.status(500).json({ error: err.message });
  }
});

// 4. Cafeteria Scan Endpoint (Double-Eating Prevention + Fasting Logic)
app.post("/api/scan_cafe/", async (req, res) => {
  try {
    const {
      qr_token,
      student_id,
      meal_date = getTodayDate(),
      meal_session = detectMealSession(),
      scanned_at = getNowTime(),
    } = req.body || {};

    const identifier = qr_token || student_id;
    const student = await findStudentByIdentifier(identifier);
    if (!student) {
      return res.status(404).json({
        status: "DENIED",
        reason: "STUDENT_NOT_FOUND",
        message: "Invalid QR Token or Student ID",
      });
    }

    const existingMeal = await db.get(
      `SELECT * FROM meal_logs WHERE student_id = ? AND meal_date = ? AND meal_session = ?`,
      [student.student_id, meal_date, meal_session]
    );

    if (existingMeal) {
      return res.status(409).json({
        status: "DENIED",
        reason: "ALREADY_EATEN",
        message: `${student.full_name} already ate ${meal_session} on ${meal_date} at ${existingMeal.scanned_at}`,
        student,
        previous_scan: existingMeal,
      });
    }

    const fastingRow = await db.get(
      `SELECT setting_value FROM system_settings WHERE setting_key = 'fasting_season_active'`
    );
    const fastingSeasonActive = fastingRow?.setting_value === "true";
    const servedMenu =
      fastingSeasonActive && student.meal_type === "Fasting" ? "Fasting" : "Regular";

    await db.run(
      `INSERT INTO meal_logs (student_id, meal_date, meal_session, meal_type, scanned_at)
       VALUES (?, ?, ?, ?, ?)`,
      [student.student_id, meal_date, meal_session, servedMenu, scanned_at]
    );

    res.json({
      status: "GRANTED",
      message: `Access Granted (${servedMenu} Menu)`,
      meal_date,
      meal_session,
      served_menu: servedMenu,
      fasting_season_active: fastingSeasonActive,
      scanned_at,
      student,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 5. Clinic Scan Endpoint
app.post("/api/scan_clinic/", async (req, res) => {
  try {
    const {
      qr_token,
      student_id,
      visit_date = getTodayDate(),
      visited_at = getNowTime(),
      reason = "General Checkup",
    } = req.body || {};

    const identifier = qr_token || student_id;
    const student = await findStudentByIdentifier(identifier);
    if (!student) {
      return res.status(404).json({
        status: "DENIED",
        reason: "STUDENT_NOT_FOUND",
        message: "Student not found",
      });
    }

    await db.run(
      `INSERT INTO clinic_logs (student_id, visit_date, visited_at, reason)
       VALUES (?, ?, ?, ?)`,
      [student.student_id, visit_date, visited_at, reason]
    );

    res.json({
      status: "LOGGED",
      message: `Clinic visit logged for ${student.full_name}`,
      visit_date,
      visited_at,
      reason,
      student,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 6. Clearance & Print-Lock Control Endpoint
app.post("/api/clearance/update", async (req, res) => {
  try {
    const {
      student_id,
      qr_token,
      clearance_status,
      library_status,
      clinic_status,
      dorm_block,
      dorm_room,
      print_allowed,
    } = req.body || {};

    const student = await findStudentByIdentifier(student_id || qr_token);
    if (!student) {
      return res.status(404).json({ error: "Student not found" });
    }

    const nextClearance = clearance_status ?? student.clearance_status;
    const nextLibrary = library_status ?? student.library_status;
    const nextClinic = clinic_status ?? student.clinic_status;
    const nextDormBlock = dorm_block ?? student.dorm_block;
    const nextDormRoom = dorm_room ?? student.dorm_room;
    const nextPrintAllowed =
      typeof print_allowed === "number" || typeof print_allowed === "boolean"
        ? Number(Boolean(print_allowed))
        : computePrintAllowed(nextClearance, nextLibrary, nextClinic);

    await db.run(
      `UPDATE students
       SET clearance_status = ?, library_status = ?, clinic_status = ?,
           dorm_block = ?, dorm_room = ?, print_allowed = ?
       WHERE student_id = ?`,
      [
        nextClearance,
        nextLibrary,
        nextClinic,
        nextDormBlock,
        nextDormRoom,
        nextPrintAllowed,
        student.student_id,
      ]
    );

    const updated = await findStudentByIdentifier(student.student_id);
    res.json({
      message: "Clearance and print permission updated",
      student: updated,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 7. Fasting Season Toggle Endpoint (for Admin Dashboard)
app.get("/api/fasting-season", async (req, res) => {
  const row = await db.get(
    `SELECT setting_value FROM system_settings WHERE setting_key = 'fasting_season_active'`
  );
  res.json({ fasting_season_active: row?.setting_value === "true" });
});

app.post("/api/fasting-season", async (req, res) => {
  const { fasting_season_active } = req.body || {};
  if (typeof fasting_season_active !== "boolean") {
    return res
      .status(400)
      .json({ error: "Provide 'fasting_season_active' as true or false" });
  }
  await db.run(
    `INSERT INTO system_settings (setting_key, setting_value)
     VALUES ('fasting_season_active', ?)
     ON CONFLICT(setting_key) DO UPDATE SET setting_value = excluded.setting_value`,
    [String(fasting_season_active)]
  );
  res.json({
    message: "Fasting season updated",
    fasting_season_active,
  });
});

// 8. Cafeteria Daily, Weekly & Monthly Summary Report
app.get("/api/cafe/summary", async (req, res) => {
  try {
    const today = req.query.date || getTodayDate();

    const dailyTotal = await db.get(
      `SELECT COUNT(*) AS total FROM meal_logs WHERE meal_date = ?`,
      [today]
    );
    const dailyBySession = await db.all(
      `SELECT meal_session, meal_type, COUNT(*) AS count
       FROM meal_logs WHERE meal_date = ? GROUP BY meal_session, meal_type`,
      [today]
    );
    const weeklyTotal = await db.get(
      `SELECT COUNT(*) AS total FROM meal_logs WHERE meal_date >= date(?, '-6 days') AND meal_date <= ?`,
      [today, today]
    );
    const monthlyTotal = await db.get(
      `SELECT COUNT(*) AS total FROM meal_logs WHERE strftime('%Y-%m', meal_date) = strftime('%Y-%m', ?)`,
      [today]
    );

    res.json({
      date: today,
      daily: {
        total_meals: dailyTotal.total,
        breakdown: dailyBySession,
      },
      weekly: {
        total_meals: weeklyTotal.total,
      },
      monthly: {
        total_meals: monthlyTotal.total,
      },
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 9. Offline Student Cache Endpoint (for Scanner Offline Mode)
app.get("/api/students/offline_cache", async (req, res) => {
  try {
    const students = await db.all(`SELECT * FROM students ORDER BY id ASC`);
    res.json({
      count: students.length,
      generated_at: new Date().toISOString(),
      students,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 10. Batch Sync Endpoint for Queued Offline Scans
app.post("/api/sync_scans/", async (req, res) => {
  try {
    const scans = Array.isArray(req.body?.scans) ? req.body.scans : [];
    const results = {
      synced_cafe: 0,
      skipped_duplicate_cafe: 0,
      synced_clinic: 0,
      not_found: 0,
    };

    for (const item of scans) {
      const student = await findStudentByIdentifier(item.qr_token || item.student_id);
      if (!student) {
        results.not_found += 1;
        continue;
      }

      if (item.module === "cafe") {
        const mealDate = item.meal_date || getTodayDate();
        const mealSession = item.meal_session || detectMealSession();
        const scannedAt = item.scanned_at || getNowTime();

        const dup = await db.get(
          `SELECT id FROM meal_logs WHERE student_id = ? AND meal_date = ? AND meal_session = ?`,
          [student.student_id, mealDate, mealSession]
        );
        if (dup) {
          results.skipped_duplicate_cafe += 1;
          continue;
        }

        await db.run(
          `INSERT INTO meal_logs (student_id, meal_date, meal_session, meal_type, scanned_at)
           VALUES (?, ?, ?, ?, ?)`,
          [student.student_id, mealDate, mealSession, student.meal_type, scannedAt]
        );
        results.synced_cafe += 1;
      } else if (item.module === "clinic") {
        const visitDate = item.visit_date || getTodayDate();
        const visitedAt = item.visited_at || getNowTime();
        const reason = item.reason || "Offline Visit";

        await db.run(
          `INSERT INTO clinic_logs (student_id, visit_date, visited_at, reason)
           VALUES (?, ?, ?, ?)`,
          [student.student_id, visitDate, visitedAt, reason]
        );
        results.synced_clinic += 1;
      }
    }

    res.json({
      message: "Offline scans sync completed",
      summary: results,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

initDatabase()
  .then(() => {
    app.listen(PORT, "0.0.0.0", () => {
      console.log(`MTU One-Card Node.js API running on http://0.0.0.0:${PORT}`);
    });
  })
  .catch((err) => {
    console.error("Failed to initialize database:", err);
    process.exit(1);
  })