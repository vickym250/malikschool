import React, { useState, useEffect } from "react";
import * as XLSX from "xlsx";

import {
  collection,
  addDoc,
  getDocs,
  query,
  where,
  updateDoc,
  doc,
  arrayUnion,
  serverTimestamp,
  getDoc,
  writeBatch
} from "firebase/firestore";

import { db } from "../firebase";

export default function BulkStudentImport() {

  const [loading, setLoading] = useState(false);
  const [linking, setLinking] = useState(false);
  const [subjectMapping, setSubjectMapping] = useState({});
  const [parentMobile, setParentMobile] = useState("");
  const [studentId, setStudentId] = useState("");

  const monthsFull = [
    "April", "May", "June", "July", "August",
    "September", "October", "November",
    "December", "January", "February", "March"
  ];

  const monthsShort = [
    "Apr", "May", "Jun", "Jul", "Aug",
    "Sep", "Oct", "Nov", "Dec", "Jan", "Feb", "Mar"
  ];

  // SUBJECT MAPPING
  useEffect(() => {
    const fetchMapping = async () => {
      try {
        const snap = await getDoc(
          doc(db, "school_config", "master_data")
        );

        if (snap.exists()) {
          setSubjectMapping(snap.data().mapping || {});
        }
      } catch (error) {
        console.error(error);
      }
    };

    fetchMapping();
  }, []);

  // ATTENDANCE
  const createAttendance = () => {
    return monthsFull.reduce((acc, month) => {
      acc[month] = { present: 0, absent: 0 };
      return acc;
    }, {});
  };

  // FEES
  const createFeesStructure = (session) => {
    const obj = {};
    obj[session] = {};

    monthsShort.forEach((month) => {
      obj[session][month] = {
        status: "Unpaid",
        receiptId: "",
        paidAt: ""
      };
    });

    return obj;
  };

  // "class 12", "CLASS 12", "12" -> "Class 12"
  const formatClass = (value) => {
    const s = String(value || "").trim().replace(/\s+/g, " ");
    if (!s) return "Class 12";
    const m = s.match(/^class\s*(.*)$/i);
    if (m && m[1]) return `Class ${m[1]}`;
    if (/^\d+$/.test(s)) return `Class ${s}`;
    return s;
  };

  // subjectMapping me class ka naam case-insensitive match
  const getSubjects = (className) => {
    if (subjectMapping[className]) return subjectMapping[className];
    const key = Object.keys(subjectMapping).find(
      k => k.trim().toLowerCase() === className.trim().toLowerCase()
    );
    return key ? subjectMapping[key] : [];
  };

  // ✅ FIX: Excel Date object -> "YYYY-MM-DD" string
  const toDateString = (v) => {
    if (v instanceof Date && !isNaN(v)) {
      return v.toISOString().slice(0, 10);
    }
    return String(v || "").trim();
  };

  // EXCEL IMPORT
  const handleFileUpload = async (e) => {

    const file = e.target.files?.[0];
    if (!file) return;

    setLoading(true);

    try {

      // ✅ FIX: type "array" is required for ArrayBuffer
      const workbook = XLSX.read(
        await file.arrayBuffer(),
        { type: "array", cellDates: true }
      );

      const sheet = workbook.Sheets[
        workbook.SheetNames[0]
      ];

      const rawData = XLSX.utils.sheet_to_json(
        sheet,
        { defval: "", blankrows: false }
      );

      if (!rawData.length) {
        alert("Excel empty hai");
        return;
      }

      // EXCEL HEADER MAPPING
      const normalize = (value) =>
        String(value || "")
          .trim()
          .toLowerCase()
          .replace(/[\s_-]+/g, "");

      const excelData = rawData
        .map((original) => {

          const row = {};

          Object.keys(original).forEach((key) => {
            row[normalize(key)] = original[key];
          });

          return {
            name: String(row.studentname || row.name || "").trim(),
            fatherName: String(row.fathername || "").trim(),
            motherName: String(row.mothername || "").trim(),
            className: formatClass(row.class || row.classname),
            phone: String(row.phone || row.mobile || "").trim(),
            address: String(row.address || "").trim(),
            gender: String(row.gender || "").trim(),
            dob: toDateString(row.dob),
            category: String(row.category || "").trim(),
            aadhaar: String(row.aadhaar || "").trim(),
            session: String(row.session || "2025-26").trim()
          };
        })
        // completely empty rows skip
        .filter(r => r.name || r.fatherName);

      if (!excelData.length) {
        alert("Excel me koi valid row nahi mili");
        return;
      }

      const invalid = excelData.filter(
        r => !r.name || !r.fatherName
      );

      if (invalid.length) {
        alert(
          `${invalid.length} rows me Name ya Father Name missing hai`
        );
        return;
      }

      const sessions = [
        ...new Set(excelData.map(r => r.session))
      ];

      const classes = [
        ...new Set(excelData.map(r => r.className))
      ];

      // REGISTRATION TRACKER
      const regTracker = {};

      for (const session of sessions) {

        const snap = await getDocs(
          query(
            collection(db, "students"),
            where("session", "==", session)
          )
        );

        let max = 1000;

        snap.forEach(d => {
          const n = parseInt(d.data().regNo);
          if (!isNaN(n) && n > max) max = n;
        });

        regTracker[session] = max;
      }

      // ROLL TRACKER + EXISTING STUDENTS (duplicate check)
      const rollTracker = {};
      const existingKeys = new Set();

      for (const cls of classes) {

        rollTracker[cls] = {};

        for (const session of sessions) {

          const snap = await getDocs(
            query(
              collection(db, "students"),
              where("className", "==", cls),
              where("session", "==", session)
            )
          );

          let max = 0;

          snap.forEach(d => {
            const data = d.data();
            const n = parseInt(data.rollNumber);
            if (!isNaN(n) && n > max) max = n;

            if (!data.deletedAt) {
              existingKeys.add(
                [
                  data.name,
                  data.fatherName,
                  cls,
                  session
                ].map(x => String(x || "").trim().toLowerCase()).join("|")
              );
            }
          });

          rollTracker[cls][session] = max;
        }
      }

      let success = 0;
      let failed = 0;
      let skipped = 0;
      const errors = [];

      // IMPORT
      for (const row of excelData) {

        try {

          const session = row.session;
          const className = row.className;

          // ✅ already imported student -> skip (no duplicates on re-run)
          const key = [row.name, row.fatherName, className, session]
            .map(x => x.toLowerCase()).join("|");

          if (existingKeys.has(key)) {
            skipped++;
            continue;
          }

          const regNo = String(regTracker[session] + 1);
          const rollNumber = String(
            rollTracker[className][session] + 1
          );

          // ✅ Parent + Student ek saath (atomic) — adhura data nahi bachega
          const parentRef = doc(collection(db, "parents"));
          const studentRef = doc(collection(db, "students"));

          const batch = writeBatch(db);

          batch.set(parentRef, {
            fatherName: row.fatherName,
            motherName: row.motherName,
            phone: "",
            address: row.address,
            students: [studentRef.id],
            fcmTokens: [],
            mergedInto: null,
            createdAt: serverTimestamp()
          });

          batch.set(studentRef, {
            name: row.name,
            className,
            rollNumber,
            regNo,
            phone: "",
            fatherName: row.fatherName,
            motherName: row.motherName,
            address: row.address,
            aadhaar: row.aadhaar,
            gender: row.gender,
            category: row.category,
            dob: row.dob,
            session,
            admissionDate: "",
            transportId: "",
            transportFees: 0,
            isTransferStudent: false,
            pnrNumber: "",
            photoURL: "",
            parentId: parentRef.id,
            subjects: getSubjects(className),
            attendance: createAttendance(),
            fees: createFeesStructure(session),
            currentBalance: 0,
            docAadhaar: false,
            docMarksheet: false,
            docTC: false,
            docPhoto: false,
            fcmTokens: [],
            deletedAt: null,
            createdAt: serverTimestamp()
          });

          await batch.commit();

          // counters tabhi badhao jab save ho jaye
          regTracker[session] += 1;
          rollTracker[className][session] += 1;
          existingKeys.add(key);

          success++;

        } catch (error) {
          failed++;
          errors.push(`${row.name}: ${error.code || error.message}`);
          console.error("Import Error:", row.name, error);
        }
      }

      alert(
        `Import Completed\n` +
        `Total: ${excelData.length}\n` +
        `Success: ${success}\n` +
        `Skipped (already exist): ${skipped}\n` +
        `Failed: ${failed}` +
        (errors.length ? `\n\nErrors:\n${errors.slice(0, 5).join("\n")}` : "")
      );

    } catch (error) {
      console.error(error);
      alert("Import Failed: " + error.message);

    } finally {
      setLoading(false);
      e.target.value = "";
    }
  };

  // 🔥 PARENT MOBILE LINKING
  const updateParentMobileAndLinkChildren = async () => {

    try {

      setLinking(true);

      const phone = parentMobile.replace(/\D/g, "");

      if (phone.length !== 10) {
        throw new Error("10 digit mobile number dalo");
      }

      if (!studentId.trim()) {
        throw new Error("Student ID dalo");
      }

      // CURRENT STUDENT
      const studentRef = doc(db, "students", studentId.trim());
      const studentSnap = await getDoc(studentRef);

      if (!studentSnap.exists()) {
        throw new Error("Student nahi mila");
      }

      const current = studentSnap.data();
      const fatherName = String(
        current.fatherName || ""
      ).trim();

      if (!fatherName) {
        throw new Error("Father name missing hai");
      }

      // FIND STUDENTS WITH SAME FATHER NAME
      const studentQuery = query(
        collection(db, "students"),
        where("fatherName", "==", fatherName)
      );

      const studentSnapAll = await getDocs(studentQuery);

      const children = studentSnapAll.docs.filter(d => {
        const data = d.data();

        return (
          String(data.fatherName || "").trim().toLowerCase() ===
          fatherName.toLowerCase() &&
          !data.deletedAt
        );
      });

      if (!children.length) {
        throw new Error("Children nahi mile");
      }

      const names = children.map(
        d => d.data().name
      );

      const confirmLink = window.confirm(
        `Father: ${fatherName}\n` +
        `Mobile: ${phone}\n\n` +
        `Children found:\n${names.join("\n")}\n\n` +
        `Kya ye sabhi ek hi family ke bachche hain?`
      );

      if (!confirmLink) return;

      // CHECK WHETHER PHONE ALREADY BELONGS TO ANOTHER PARENT
      const phoneQuery = query(
        collection(db, "parents"),
        where("phone", "==", phone)
      );

      const phoneSnap = await getDocs(phoneQuery);

      let parentId = null;

      if (!phoneSnap.empty) {

        const validParent = phoneSnap.docs.find(
          d => !d.data().mergedInto
        );

        if (validParent) {
          parentId = validParent.id;
        }
      }

      if (!parentId) {
        parentId = current.parentId || null;
      }

      if (!parentId) {

        const newParent = await addDoc(
          collection(db, "parents"),
          {
            fatherName,
            motherName: current.motherName || "",
            phone,
            address: current.address || "",
            students: [],
            fcmTokens: [],
            mergedInto: null,
            createdAt: serverTimestamp()
          }
        );

        parentId = newParent.id;
      }

      // UPDATE PARENT
      const parentRef = doc(db, "parents", parentId);

      await updateDoc(parentRef, {
        fatherName,
        phone,
        motherName: current.motherName || "",
        address: current.address || "",
        students: arrayUnion(
          ...children.map(d => d.id)
        ),
        mergedInto: null,
        updatedAt: serverTimestamp()
      });

      // UPDATE ALL CHILDREN
      for (const child of children) {

        await updateDoc(
          doc(db, "students", child.id),
          {
            parentId,
            phone,
            updatedAt: serverTimestamp()
          }
        );
      }

      // MARK OLD PARENT RECORDS MERGED
      const oldParentIds = [
        ...new Set(
          children
            .map(d => d.data().parentId)
            .filter(id => id && id !== parentId)
        )
      ];

      for (const oldId of oldParentIds) {

        await updateDoc(
          doc(db, "parents", oldId),
          {
            students: [],
            phone: "",
            mergedInto: parentId,
            updatedAt: serverTimestamp()
          }
        );
      }

      alert(
        `Parent Mobile Updated!\n` +
        `Father: ${fatherName}\n` +
        `Mobile: ${phone}\n` +
        `Children Linked: ${children.length}`
      );

      setParentMobile("");
      setStudentId("");

    } catch (error) {

      console.error("Parent Linking Error:", error);
      alert(error.message);

    } finally {
      setLinking(false);
    }
  };

  return (

    <div className="p-6 space-y-6 bg-white rounded-2xl shadow-xl max-w-xl">

      {/* BULK IMPORT */}
      <div>

        <h2 className="text-xl font-bold mb-2">
          🚀 PRO Bulk Student Import
        </h2>

        <p className="text-sm text-gray-500 mb-3">
          Excel Columns: Student Name, Father Name, Class, Session
        </p>

        <input
          type="file"
          accept=".xlsx,.xls,.csv"
          onChange={handleFileUpload}
          disabled={loading}
          className="border p-2 w-full rounded-lg"
        />

        {loading && (
          <p className="mt-3 text-blue-600 font-bold">
            Importing Students...
          </p>
        )}

      </div>

      <hr />

      {/* PARENT MOBILE LINKING */}
      <div>

        <h2 className="text-xl font-bold mb-2">
          👨‍👩‍👧 Parent Mobile Linking
        </h2>

        <p className="text-sm text-gray-500 mb-4">
          Kisi ek student ki ID aur parent ka mobile number dalo.
          Same father name wale bachchon ko ek Parent Account se link kiya jayega.
        </p>

        <label className="block text-sm font-medium mb-1">
          Student Firestore ID
        </label>

        <input
          type="text"
          value={studentId}
          onChange={e => setStudentId(e.target.value)}
          placeholder="Student Document ID"
          className="border p-3 rounded-lg w-full mb-3"
        />

        <label className="block text-sm font-medium mb-1">
          Parent Mobile Number
        </label>

        <input
          type="tel"
          maxLength={10}
          value={parentMobile}
          onChange={e =>
            setParentMobile(
              e.target.value.replace(/\D/g, "").slice(0, 10)
            )
          }
          placeholder="10 digit mobile number"
          className="border p-3 rounded-lg w-full mb-4"
        />

        <button
          type="button"
          onClick={updateParentMobileAndLinkChildren}
          disabled={linking}
          className="bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white font-bold px-5 py-3 rounded-lg w-full"
        >
          {linking
            ? "Linking Children..."
            : "Save Mobile & Link Children"}
        </button>

      </div>

    </div>
  );
}
