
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
  getDoc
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

  // EXCEL IMPORT
  const handleFileUpload = async (e) => {

    const file = e.target.files?.[0];
    if (!file) return;

    setLoading(true);

    try {

      const workbook = XLSX.read(
        await file.arrayBuffer(),
        { cellDates: true }
      );

      const sheet = workbook.Sheets[
        workbook.SheetNames[0]
      ];

      const rawData = XLSX.utils.sheet_to_json(
        sheet,
        { defval: "" }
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

      const excelData = rawData.map((original) => {

        const row = {};

        Object.keys(original).forEach((key) => {
          row[normalize(key)] = original[key];
        });

        return {
          name: row.studentname || row.name || "",
          fatherName: row.fathername || "",
          motherName: row.mothername || "",
          className: String(
            row.class || row.classname || "12th"
          ).trim(),
          phone: String(row.phone || row.mobile || "").trim(),
          address: row.address || "",
          gender: row.gender || "",
          dob: row.dob || "",
          category: row.category || "",
          aadhaar: row.aadhaar || "",
          session: row.session || "2025-26"
        };
      });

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

      // ROLL TRACKER
      const rollTracker = {};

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
            const n = parseInt(d.data().rollNumber);
            if (!isNaN(n) && n > max) max = n;
          });

          rollTracker[cls][session] = max;
        }
      }

      let success = 0;
      let failed = 0;

      // IMPORT
      for (const row of excelData) {

        try {

          const session = row.session;
          const className = row.className;

          regTracker[session] =
            (regTracker[session] || 1000) + 1;

          rollTracker[className][session] =
            (rollTracker[className][session] || 0) + 1;

          const regNo = String(regTracker[session]);
          const rollNumber = String(
            rollTracker[className][session]
          );

          // CREATE SEPARATE PARENT RECORD
          // Mobile will be added later
          const parentDoc = await addDoc(
            collection(db, "parents"),
            {
              fatherName: row.fatherName,
              motherName: row.motherName,
              phone: "",
              address: row.address,
              students: [],
              fcmTokens: [],
              mergedInto: null,
              createdAt: serverTimestamp()
            }
          );

          const parentId = parentDoc.id;

          // CREATE STUDENT
          const studentDoc = await addDoc(
            collection(db, "students"),
            {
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
              parentId,
              subjects: subjectMapping[className] || [],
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
            }
          );

          // LINK STUDENT TO PARENT
          await updateDoc(
            doc(db, "parents", parentId),
            {
              students: arrayUnion(studentDoc.id)
            }
          );

          success++;

        } catch (error) {
          failed++;
          console.error("Import Error:", row.name, error);
        }
      }

      alert(
        `Import Completed\nTotal: ${excelData.length}\nSuccess: ${success}\nFailed: ${failed}`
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
      const studentRef = doc(db, "students", studentId);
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

      // FILTER SAME SCHOOL SESSION IS NOT REQUIRED:
      // Parent may have children in different classes/sessions.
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

      // IMPORTANT:
      // Father name alone can match unrelated families.
      // Check the displayed children before confirming linking.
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

      // Use existing parent with same phone if found
      if (!phoneSnap.empty) {

        const validParent = phoneSnap.docs.find(
          d => !d.data().mergedInto
        );

        if (validParent) {
          parentId = validParent.id;
        }
      }

      // If no parent with phone, reuse current student parent
      if (!parentId) {
        parentId = current.parentId || null;
      }

      // CREATE PARENT IF NEEDED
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
          Excel Columns: Student Name, Father Name, Class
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
