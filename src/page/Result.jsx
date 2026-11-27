import React, { useState, useEffect, useRef } from "react";
import { db } from "../firebase";
import {
  collection, getDocs, query, where, serverTimestamp,
  doc, updateDoc, runTransaction
} from "firebase/firestore";
import toast, { Toaster } from "react-hot-toast";
import { useNavigate } from "react-router-dom";

/* ==========================================
   PERCENTAGE LOGIC — AllReport.jsx (Report Card) JAISA HI
   - Art subject: marks total me NAHI judte (sirf grade dikhta hai)
   - Ek subject ka sirf pehla row gina jata hai
   - Annual  = Half-Yearly + Annual dono ke rows ka total
   - Quarterly / Half-Yearly = sirf apne exam ke rows
   - percent = (obt / max) * 100 -> 2 decimal
   ========================================== */

// Text normalize: extra space, capital/small ka farak khatam
const norm = (s) => String(s || "").replace(/\s+/g, " ").trim().toLowerCase();

// Student key: studentId ya name
const keyOf = (r) => (r.studentId ? String(r.studentId) : norm(r.name));

// Art ko pehchanne ke liye (AllReport jaisa hi)
const isArtSub = (name = "") =>
  ["art", "arts", "drawing", "artcraft", "artandcraft"].includes(
    String(name).toLowerCase().replace(/[^a-z]/g, "")
  );

const sumRows = (examDoc) => {
  const rows = Array.isArray(examDoc?.rows) ? examDoc.rows : [];
  const seen = new Set();
  let obt = 0;
  let max = 0;
  rows.forEach((r) => {
    if (isArtSub(r.subject)) return; // Art: marks total me nahi
    if (seen.has(r.subject)) return; // same subject dobara ho to sirf pehla
    seen.add(r.subject);
    obt += Number(r.marks) || 0;
    max += Number(r.total) || 0;
  });
  return { obt, max };
};

// Ek student + class ka sirf ek (latest) doc rakho — duplicate hatao
const dedupeDocs = (docs) => {
  const map = new Map();
  const time = (d) => d.updatedAt?.seconds || d.createdAt?.seconds || 0;
  docs.forEach((d) => {
    const k = `${norm(d.className)}|${keyOf(d)}`;
    const old = map.get(k);
    if (!old || time(d) >= time(old)) map.set(k, d);
  });
  return [...map.values()];
};

const getCombinedPercentage = (halfMap, primaryRes, primaryExam) => {
  if (!primaryRes) return 0;
  let { obt, max } = sumRows(primaryRes);

  // SIRF Annual me Half-Yearly judega
  if (primaryExam === "Annual") {
    const halfRes = halfMap.get(`${norm(primaryRes.className)}|${keyOf(primaryRes)}`);
    if (halfRes) {
      const half = sumRows(halfRes);
      obt += half.obt;
      max += half.max;
    }
  }

  return max > 0 ? Number(((obt / max) * 100).toFixed(2)) : 0;
};

// Report card wala grade scale
const getGrade = (pct) => {
  const p = Number(pct) || 0;
  if (p >= 91) return "A+";
  if (p >= 81) return "A";
  if (p >= 71) return "B+";
  if (p >= 61) return "B";
  if (p >= 51) return "C";
  if (p >= 40) return "D";
  return "E";
};

// Display ke liye hamesha 2 decimal (AllReport jaisa)
const fmtPct = (p) => Number(p || 0).toFixed(2);

// Same percentage walon ko same rank (1, 2, 2, 4 ...)
const withRanks = (list) => {
  const sorted = [...list].sort((a, b) => b.percentage - a.percentage);
  let rank = 0, prev = null;
  return sorted.map((r, i) => {
    if (r.percentage !== prev) { rank = i + 1; prev = r.percentage; }
    return { ...r, rank };
  });
};

const FIXED_CLASSES = [
  "Nursery", "LKG", "UKG",
  "Class 1", "Class 2", "Class 3", "Class 4",
  "Class 5", "Class 6", "Class 7", "Class 8"
];

// School toppers / school rank me ye classes count nahi hongi
const EXCLUDED_FROM_SCHOOL_TOPPERS = ["Nursery", "LKG", "UKG"];
const EXCLUDED_NORM = EXCLUDED_FROM_SCHOOL_TOPPERS.map(norm);

const EXAM_TYPES = ["Quarterly", "Half-Yearly", "Annual"];

export default function FinalResultPage() {
  const navigate = useNavigate();

  const LS_PREFIX = "finalResult_";
  const getSaved = (key, fallback) => {
    try {
      const val = localStorage.getItem(LS_PREFIX + key);
      return val !== null && val !== "" ? val : fallback;
    } catch {
      return fallback;
    }
  };
  const saveToLS = (key, value) => {
    try { localStorage.setItem(LS_PREFIX + key, value); } catch {}
  };

  const [session, setSession] = useState(() => getSaved("session", "2025-26"));
  const availableSessions = ["2024-25", "2025-26", "2026-27", "2027-28"];
  const [dashboardSearch, setDashboardSearch] = useState("");

  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [loading, setLoading] = useState(false);

  const [allStudents, setAllStudents] = useState([]);
  const [selectedStudentId, setSelectedStudentId] = useState("");
  const [name, setName] = useState("");
  const [studentSearch, setStudentSearch] = useState("");
  const [cls, setCls] = useState(() => getSaved("cls", ""));
  const [exam, setExam] = useState(() => getSaved("exam", "Annual"));
  const [rows, setRows] = useState([{ subject: "", total: "100", marks: "" }]);

  // Dashboard (filter wali class + exam) ka data
  const [resultList, setResultList] = useState([]);
  // Form (cls + exam) ke "already done" check ka data — dashboard se alag
  const [formResults, setFormResults] = useState([]);

  const [filterClass, setFilterClass] = useState(() => getSaved("filterClass", ""));
  const [filterExam, setFilterExam] = useState(() => getSaved("filterExam", "Annual"));

  useEffect(() => { saveToLS("session", session); }, [session]);
  useEffect(() => { saveToLS("cls", cls); }, [cls]);
  useEffect(() => { saveToLS("exam", exam); }, [exam]);
  useEffect(() => { saveToLS("filterClass", filterClass); }, [filterClass]);
  useEffect(() => { saveToLS("filterExam", filterExam); }, [filterExam]);

  const [subjectMaster, setSubjectMaster] = useState({});
  const [classesList, setClassesList] = useState([]);
  const [showDropdown, setShowDropdown] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0); // save/delete ke baad reload trigger

  const [globalMax, setGlobalMax] = useState("100");
  const [magicMin, setMagicMin] = useState("50");
  const [magicMax, setMagicMax] = useState("90");

  const [schoolToppers, setSchoolToppers] = useState([]);
  const [classToppers, setClassToppers] = useState([]);

  /* =========================================================
     TIMETABLE SE CLASS + EXAM WISE SUBJECTS
     ========================================================= */
  useEffect(() => {
    const fetchTimetableSubjects = async () => {
      try {
        const snap = await getDocs(collection(db, "Timetables"));
        const mapping = {};

        snap.docs.forEach((classDoc) => {
          const data = classDoc.data() || {};
          const perExam = {};

          EXAM_TYPES.forEach((examType) => {
            const periods = Array.isArray(data[examType]) ? data[examType] : [];
            const subjectsForExam = [];

            periods.forEach((p) => {
              if (!p || p.isHoliday) return;
              [p.subject, p.subject2].forEach((rawSub) => {
                const sub = String(rawSub || "").trim();
                if (!sub || sub === "---") return;
                if (!subjectsForExam.some((s) => s.toLowerCase() === sub.toLowerCase())) {
                  subjectsForExam.push(sub);
                }
              });
            });

            subjectsForExam.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
            perExam[examType] = subjectsForExam;
          });

          mapping[classDoc.id] = perExam;
        });

        setSubjectMaster(mapping);
        setClassesList(FIXED_CLASSES);
        setCls((prev) => prev || FIXED_CLASSES[0]);
        setFilterClass((prev) => prev || FIXED_CLASSES[0]);
      } catch (err) {
        console.error("Timetable subjects fetch error:", err);
        toast.error("Timetable se subjects load nahi ho paaye.");
        setClassesList(FIXED_CLASSES);
        setCls((prev) => prev || FIXED_CLASSES[0]);
        setFilterClass((prev) => prev || FIXED_CLASSES[0]);
      }
    };

    fetchTimetableSubjects();
  }, []);

  /* =========================================================
     DASHBOARD DATA (TABLE + TOPPERS + RANKS) — hamesha filterClass/filterExam se
     Stale response guard (reqRef) se race condition khatam.
     ========================================================= */
  const dashReqRef = useRef(0);

  useEffect(() => {
    if (!filterClass) return;
    const reqId = ++dashReqRef.current;

    const run = async () => {
      try {
        // Poore session + exam ke saare results (saari classes)
        const allSnap = await getDocs(query(
          collection(db, "examResults"),
          where("session", "==", session),
          where("exam", "==", filterExam),
          where("delete_at", "==", null)
        ));
        const allExamDocs = dedupeDocs(
          allSnap.docs.map((d) => ({ ...d.data(), id: d.id }))
        );

        // Annual ho to Half-Yearly bhi chahiye (map: class|student -> doc)
        const halfMap = new Map();
        if (filterExam === "Annual") {
          const halfSnap = await getDocs(query(
            collection(db, "examResults"),
            where("session", "==", session),
            where("exam", "==", "Half-Yearly"),
            where("delete_at", "==", null)
          ));
          dedupeDocs(halfSnap.docs.map((d) => ({ ...d.data(), id: d.id }))).forEach((d) => {
            halfMap.set(`${norm(d.className)}|${keyOf(d)}`, d);
          });
        }

        // Ek hi function se sabka percentage — table aur toppers dono me SAME value
        const withPercentage = allExamDocs.map((d) => ({
          ...d,
          percentage: getCombinedPercentage(halfMap, d, filterExam),
        }));

        // Purana request ka response ignore karo
        if (reqId !== dashReqRef.current) return;

        // School rank: Nursery/LKG/UKG ko chhod kar baaki classes me
        const schoolEligible = withPercentage.filter(
          (d) => !EXCLUDED_NORM.includes(norm(d.className))
        );
        const schoolRanked = withRanks(schoolEligible);
        const schoolRankById = new Map(schoolRanked.map((r) => [r.id, r.rank]));

        // Class rank: sirf selected class me
        const classDocs = withPercentage.filter(
          (d) => norm(d.className) === norm(filterClass)
        );
        const classRanked = withRanks(classDocs);
        const classRankById = new Map(classRanked.map((r) => [r.id, r.rank]));

        // Table
        setResultList(
          classDocs.map((d) => ({
            ...d,
            grade: getGrade(d.percentage),
            classRank: classRankById.get(d.id),
            schoolRank: schoolRankById.get(d.id),
          }))
        );

        // Toppers (wahi ranks jo table me hain)
        setSchoolToppers(
          schoolRanked.slice(0, 3).map((d) => ({
            name: d.name, className: d.className, percentage: d.percentage, rank: d.rank,
          }))
        );
        setClassToppers(
          classRanked.slice(0, 3).map((d) => ({
            name: d.name, studentId: d.studentId, percentage: d.percentage, rank: d.rank,
          }))
        );
      } catch (err) {
        console.error("Fetch Results Error:", err);
      }
    };

    run();
  }, [filterClass, filterExam, session, refreshKey]);

  /* =========================================================
     FORM KE LIYE "ALREADY DONE" LIST (cls + exam)
     ========================================================= */
  useEffect(() => {
    if (!showForm || !cls) return;
    let cancelled = false;

    (async () => {
      try {
        const snap = await getDocs(query(
          collection(db, "examResults"),
          where("className", "==", cls),
          where("exam", "==", exam),
          where("session", "==", session),
          where("delete_at", "==", null)
        ));
        if (!cancelled) setFormResults(snap.docs.map((d) => ({ ...d.data(), id: d.id })));
      } catch (err) {
        console.error("Form results fetch error:", err);
      }
    })();

    return () => { cancelled = true; };
  }, [showForm, cls, exam, session, refreshKey]);

  /* =========================================================
     STUDENTS + SUBJECT ROWS
     ========================================================= */
  useEffect(() => {
    if (!cls) return;
    let cancelled = false;

    (async () => {
      const q = query(collection(db, "students"), where("className", "==", cls), where("session", "==", session));
      const snap = await getDocs(q);
      if (!cancelled) setAllStudents(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
    })();

    if (!editingId) {
      const subsForExam = subjectMaster[cls]?.[exam] || [];
      setRows(subsForExam.map((sub) => ({ subject: sub, total: globalMax, marks: "" })));
    }

    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cls, exam, subjectMaster, editingId, session]);

  const applyGlobalMax = (val) => {
    setGlobalMax(val);
    setRows(rows.map((r) => ({ ...r, total: val })));
  };

  const magicFillMarks = () => {
    const min = parseInt(magicMin);
    const max = parseInt(magicMax);
    if (isNaN(min) || isNaN(max) || min > max) return toast.error("Check Min/Max Range!");
    setRows(rows.map((r) => ({ ...r, marks: (Math.floor(Math.random() * (max - min + 1)) + min).toString() })));
    toast.success("Magic Fill Applied!");
  };

  const handleViewResult = (r) => {
    if (r.exam === "Annual") {
      navigate(`/marksheet/${r.studentId}/${r.session}`);
    } else {
      navigate(`/all-report/${r.studentId}/${r.session}?exam=${encodeURIComponent(r.exam)}`);
    }
  };

  const handlePrintAll = () => {
    const className = filterClass.replace(/\s+/g, "");
    if (filterExam === "Annual") {
      navigate(`/marksheet/${className}/${session}`);
    } else {
      navigate(`/all-report/${className}/${session}?exam=${encodeURIComponent(filterExam)}`);
    }
  };

  // Immutable update — purana code row object ko seedha mutate karta tha
  const handleRowChange = (index, field, value) => {
    setRows((prev) => prev.map((r, i) => (i === index ? { ...r, [field]: value } : r)));
  };

  const saveResult = async () => {
    if (!selectedStudentId) return toast.error("Student select karo!");
    const isAlreadyDone = formResults.some(
      (res) => String(res.studentId) === String(selectedStudentId) && res.exam === exam && res.session === session
    );
    if (!editingId && isAlreadyDone) return toast.error("Result already exists!");

    if (!rows.length) return toast.error("Timetable me is class ka subject nahi mila!");

    setLoading(true);
    try {
      const student = allStudents.find((s) => s.id === selectedStudentId);

      // Student doc ka id alag, baaki poora data result me.
      // percentage/rows jaise fields student data se aa jayein to bhi result me na ghusein.
      const { id: _studentDocId, percentage: _p, rows: _r, ...studentData } = student || {};

      const cleanRows = rows
        .filter((r) => String(r.subject).trim() !== "")
        .map((r) => ({
          subject: String(r.subject).trim(),
          total: Number(r.total) || 0,
          marks: Number(r.marks) || 0,
        }));

      // srNo: existing me se max + 1 (size + 1 delete ke baad duplicate de sakta tha)
      let finalSrNo;
      if (!editingId) {
        const countSnap = await getDocs(query(
          collection(db, "examResults"),
          where("className", "==", cls),
          where("exam", "==", exam),
          where("session", "==", session),
          where("delete_at", "==", null)
        ));
        const maxSr = countSnap.docs.reduce((m, d) => Math.max(m, Number(d.data().srNo) || 0), 0);
        finalSrNo = Math.max(maxSr, countSnap.size) + 1;
      }

      await runTransaction(db, async (transaction) => {
        const resultDocRef = editingId
          ? doc(db, "examResults", editingId)
          : doc(collection(db, "examResults"));

        const payload = {
          ...studentData,
          session,
          studentId: selectedStudentId,
          name: student?.name || name,
          className: cls,
          exam,
          rows: cleanRows,
          updatedAt: serverTimestamp(),
          delete_at: null,
        };

        if (editingId) {
          transaction.update(resultDocRef, payload);
        } else {
          payload.srNo = finalSrNo;
          payload.createdAt = serverTimestamp();
          transaction.set(resultDocRef, payload);
        }
      });

      toast.success("Result Saved!");
      setShowForm(false);
      setEditingId(null);
      setRefreshKey((k) => k + 1);
    } catch (e) {
      console.error(e);
      toast.error("Save failed.");
    } finally {
      setLoading(false);
    }
  };

  const softDeleteResult = async (id) => {
    if (!window.confirm("Kyo bhai, sach me delete karna hai?")) return;
    try {
      await updateDoc(doc(db, "examResults", id), {
        delete_at: serverTimestamp(),
        srNo: null,
      });
      toast.success("Result moved to trash (Soft Delete)");
      setRefreshKey((k) => k + 1);
    } catch (err) {
      toast.error("Delete failed!");
    }
  };

  // Nursery/LKG/UKG select ho to School Toppers card hide
  const showSchoolToppers = !EXCLUDED_NORM.includes(norm(filterClass));

  return (
    <div className="p-3 md:p-8 bg-slate-50 min-h-screen font-black italic text-slate-900 uppercase">
      <Toaster />

      <div className="max-w-7xl mx-auto">

        {/* TOPPERS SECTION */}
        <div className={`grid grid-cols-1 ${showSchoolToppers ? "md:grid-cols-2" : ""} gap-4 mb-6`}>
          {showSchoolToppers && (
          <div className="bg-gradient-to-br from-indigo-600 to-blue-700 p-5 rounded-[24px] shadow-lg text-white">
            <h3 className="text-xs mb-3 flex items-center gap-2">
              🏆 SCHOOL TOPPERS (TOP 3) — {filterExam}
              {filterExam === "Annual" && <span className="text-[8px] bg-white/20 px-2 py-0.5 rounded-full">Half-Yearly + Annual Combined</span>}
            </h3>
            <p className="text-[8px] text-indigo-200 -mt-2 mb-3">CLASS 1 TO CLASS 8 ONLY</p>
            <div className="space-y-2">
              {schoolToppers.length > 0 ? schoolToppers.map((t, i) => (
                <div key={i} className="flex justify-between items-center bg-white/10 p-2 rounded-xl border border-white/10">
                  <div className="flex items-center gap-3">
                    <span className="text-xl">0{t.rank}</span>
                    <div>
                      <p className="text-xs leading-none">{t.name}</p>
                      <p className="text-[9px] text-indigo-200 mt-1">{t.className}</p>
                    </div>
                  </div>
                  <span className="text-lg font-black">{fmtPct(t.percentage)}%</span>
                </div>
              )) : <p className="text-[10px] opacity-50">No Data Available</p>}
            </div>
          </div>
          )}

          <div className="bg-gradient-to-br from-orange-500 to-red-600 p-5 rounded-[24px] shadow-lg text-white">
            <h3 className="text-xs mb-3 flex items-center gap-2">
              ⭐ {filterClass} TOPPERS (TOP 3) — {filterExam}
              {filterExam === "Annual" && <span className="text-[8px] bg-white/20 px-2 py-0.5 rounded-full">Half-Yearly + Annual Combined</span>}
            </h3>
            <div className="space-y-2">
              {classToppers.length > 0 ? classToppers.map((t, i) => (
                <div key={i} className="flex justify-between items-center bg-white/10 p-2 rounded-xl border border-white/10">
                  <div className="flex items-center gap-3">
                    <span className="text-xl">0{t.rank}</span>
                    <p className="text-xs leading-none">{t.name}</p>
                  </div>
                  <span className="text-lg font-black">{fmtPct(t.percentage)}%</span>
                </div>
              )) : <p className="text-[10px] opacity-50">No Data Available in this Class</p>}
            </div>
          </div>
        </div>

        <div className="flex flex-col md:flex-row justify-between items-center gap-4 mb-6 bg-white p-6 rounded-[24px] md:rounded-[32px] border shadow-sm">
          <div>
            <h1 className="text-xl md:text-2xl font-black text-slate-800 italic leading-none">Result Dashboard</h1>
            <div className="flex items-center gap-2 mt-2">
              <span className="text-[9px] text-slate-400">SESSION:</span>
              <select value={session} onChange={(e) => setSession(e.target.value)} className="bg-slate-100 px-2 py-1 rounded text-[10px] font-black outline-none border-none">
                {availableSessions.map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
            </div>
          </div>
          <div className="flex gap-2">
            <button onClick={handlePrintAll} className="bg-slate-800 text-white px-6 py-3 rounded-xl font-black text-xs shadow-md">🖨️ Print All</button>
            <button
              onClick={() => {
                setEditingId(null);
                setSelectedStudentId("");
                setStudentSearch("");
                // Form default me dashboard wali class/exam se khule
                if (filterClass) setCls(filterClass);
                if (filterExam) setExam(filterExam);
                setShowForm(true);
              }}
              className="bg-indigo-600 text-white px-8 py-3 rounded-xl font-black text-xs shadow-md"
            >
              + Add Result
            </button>
          </div>
        </div>

        {/* Filters */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 mb-6">
          <div className="bg-white p-4 rounded-2xl border shadow-sm">
            <span className="text-[9px] text-slate-400">CLASS</span>
            <select className="w-full bg-transparent font-black outline-none italic" value={filterClass} onChange={(e) => setFilterClass(e.target.value)}>
              {classesList.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </div>
          <div className="bg-white p-4 rounded-2xl border shadow-sm">
            <span className="text-[9px] text-slate-400">EXAM</span>
            <select className="w-full bg-transparent font-black outline-none italic" value={filterExam} onChange={(e) => setFilterExam(e.target.value)}>
              {EXAM_TYPES.map((e) => <option key={e} value={e}>{e}</option>)}
            </select>
          </div>
          <div className="bg-indigo-600 p-4 rounded-2xl shadow-lg text-white">
            <span className="text-[9px] text-indigo-200">SEARCH</span>
            <input type="text" placeholder="NAME / ROLL NO..." className="w-full bg-transparent text-white placeholder:text-indigo-300 font-black outline-none italic" value={dashboardSearch} onChange={(e) => setDashboardSearch(e.target.value)} />
          </div>
        </div>

        {/* Results Table */}
        <div className="bg-white rounded-[24px] border shadow-sm overflow-x-auto">
          <table className="w-full text-left text-xs italic">
            <thead className="bg-slate-50 border-b text-[9px] text-slate-400 uppercase">
              <tr>
                <th className="px-6 py-4">SR. NO</th>
                <th className="px-6 py-4">Student</th>
                <th className="px-6 py-4 text-center">Exam Roll</th>
                <th className="px-6 py-4 text-center">Exam</th>
                <th className="px-6 py-4 text-center">Percentage</th>
                <th className="px-6 py-4 text-center">Grade</th>
                <th className="px-6 py-4 text-center">Class Rank</th>
                <th className="px-6 py-4 text-center">School Rank</th>
                <th className="px-6 py-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 font-black">
              {resultList
                .filter((r) =>
                  String(r.name || "").toLowerCase().includes(dashboardSearch.toLowerCase()) ||
                  (r.examRollNo && r.examRollNo.toString().includes(dashboardSearch))
                )
                .sort((a, b) => (parseInt(a.examRollNo) || 0) - (parseInt(b.examRollNo) || 0))
                .map((r) => (
                  <tr key={r.id} className="hover:bg-slate-50 transition-colors">
                    <td className="px-6 py-4 text-indigo-600">{r.srNo || "-"}</td>
                    <td className="px-6 py-4 flex items-center gap-3">
                      <div className="w-8 h-8 rounded-full bg-slate-200 overflow-hidden border">
                        {r.photoURL ? <img src={r.photoURL} className="w-full h-full object-cover" alt="S" /> : <div className="w-full h-full bg-slate-100" />}
                      </div>
                      <div>
                        <p className="text-slate-800 text-sm leading-none uppercase">{r.name}</p>
                        <p className="text-[9px] text-slate-400 italic mt-1 font-bold">Reg: {r.regNo || "N/A"}</p>
                      </div>
                    </td>
                    <td className="px-6 py-4 text-center">{r.examRollNo}</td>
                    <td className="px-6 py-4 text-center text-indigo-600">{r.exam}</td>
                    <td className="px-6 py-4 text-center font-black text-blue-600">{fmtPct(r.percentage)}%</td>
                    <td className="px-6 py-4 text-center text-indigo-600">{r.grade}</td>
                    <td className="px-6 py-4 text-center">{r.classRank}</td>
                    <td className="px-6 py-4 text-center">{r.schoolRank ?? "-"}</td>
                    <td className="px-6 py-4 text-right space-x-1">
                      <button
                        onClick={() => {
                          setEditingId(r.id);
                          setSelectedStudentId(r.studentId);
                          setStudentSearch(r.name);
                          setCls(r.className);
                          setExam(r.exam);
                          setRows((r.rows || []).map((row) => ({ ...row })));
                          setShowForm(true);
                        }}
                        className="text-blue-600 border px-3 py-1 rounded-lg font-black text-[9px] hover:bg-blue-50"
                      >
                        Edit
                      </button>
                      <button onClick={() => handleViewResult(r)} className="bg-indigo-600 text-white px-4 py-1.5 rounded-lg font-black text-[9px] hover:bg-indigo-700">View</button>
                      <button onClick={() => softDeleteResult(r.id)} className="text-red-300 ml-1 hover:text-red-600">✕</button>
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Result Entry Form */}
      {showForm && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-[150] flex items-center justify-center p-2">
          <div className="bg-white w-full max-w-4xl max-h-[92vh] rounded-[30px] shadow-2xl overflow-y-auto p-5 md:p-10 italic">
            <div className="flex justify-between items-center mb-6 border-b pb-4">
              <h2 className="text-lg font-black text-indigo-600 italic">Result Entry Form</h2>
              <button onClick={() => { setShowForm(false); setEditingId(null); }} className="bg-slate-100 p-2 px-4 rounded-full font-black">✕</button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-8">
              <div className="space-y-3">
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="text-slate-400 block text-[9px]">CLASS</label>
                    <select className="w-full bg-slate-50 p-3 rounded-2xl font-black outline-none" value={cls} onChange={(e) => setCls(e.target.value)} disabled={!!editingId}>
                      {classesList.map((c) => <option key={c} value={c}>{c}</option>)}
                    </select>
                  </div>
                  <div>
                    <label className="text-slate-400 block text-[9px]">EXAM</label>
                    <select className="w-full bg-slate-50 p-3 rounded-2xl font-black outline-none" value={exam} onChange={(e) => setExam(e.target.value)} disabled={!!editingId}>
                      {EXAM_TYPES.map((e) => <option key={e} value={e}>{e}</option>)}
                    </select>
                  </div>
                </div>
              </div>

              <div className="relative">
                <label className="text-slate-400 block text-[9px]">STUDENT SEARCH ({cls})</label>
                <input
                  type="text"
                  className="w-full bg-indigo-50/50 p-3 font-black border-2 border-indigo-100 rounded-2xl outline-none"
                  value={studentSearch}
                  onClick={() => setShowDropdown(true)}
                  onChange={(e) => { setStudentSearch(e.target.value); setShowDropdown(true); }}
                  disabled={!!editingId}
                />
                {showDropdown && !editingId && (
                  <div className="absolute left-0 w-full bg-white border-2 border-indigo-100 rounded-2xl z-20 max-h-56 overflow-y-auto shadow-xl mt-1">
                    {allStudents
                      .filter((s) =>
                        String(s.name || "").toLowerCase().includes(studentSearch.toLowerCase()) ||
                        (s.examRollNo && s.examRollNo.toString().includes(studentSearch))
                      )
                      .map((s) => {
                        const isDone = formResults.some(
                          (res) => String(res.studentId) === String(s.id) && res.exam === exam && res.session === session
                        );
                        return (
                          <div
                            key={s.id}
                            onClick={() => {
                              if (isDone) return toast.error("Already Done!");
                              setSelectedStudentId(s.id);
                              setName(s.name);
                              setStudentSearch(s.name);
                              setShowDropdown(false);
                            }}
                            className={`p-3 cursor-pointer flex justify-between items-center hover:bg-indigo-600 hover:text-white ${isDone ? "opacity-40 pointer-events-none bg-red-50" : ""}`}
                          >
                            <div className="flex flex-col">
                              <span className="text-xs uppercase">{s.name}</span>
                              <span className="text-[8px] font-bold">EXAM ROLL: {s.examRollNo}</span>
                              <span className="text-[7px] text-slate-400 mt-1">STUDENT ID: {s.id}</span>
                            </div>
                            <div className="text-right">
                              {isDone
                                ? <span className="text-[7px] font-black text-red-500">✓ {exam.toUpperCase()} DONE</span>
                                : <span className="text-[7px] font-black text-emerald-500">+ {exam.toUpperCase()}</span>}
                            </div>
                          </div>
                        );
                      })}
                  </div>
                )}
              </div>
            </div>

            {/* Magic Fill Settings */}
            <div className="flex flex-wrap items-end gap-3 mb-4 bg-slate-50 p-4 rounded-3xl border border-dashed border-slate-200">
              <div className="w-24">
                <label className="text-slate-400 block text-[7px] mb-1">ALL MAX</label>
                <input type="number" className="w-full p-2 bg-white rounded-xl font-black outline-none border text-center text-xs" value={globalMax} onChange={(e) => applyGlobalMax(e.target.value)} />
              </div>
              <div className="w-20">
                <label className="text-slate-400 block text-[7px] mb-1">MIN RANGE</label>
                <input type="number" className="w-full p-2 bg-white rounded-xl font-black outline-none border text-center text-xs text-red-500" value={magicMin} onChange={(e) => setMagicMin(e.target.value)} />
              </div>
              <div className="w-20">
                <label className="text-slate-400 block text-[7px] mb-1">MAX RANGE</label>
                <input type="number" className="w-full p-2 bg-white rounded-xl font-black outline-none border text-center text-xs text-green-600" value={magicMax} onChange={(e) => setMagicMax(e.target.value)} />
              </div>
              <button onClick={magicFillMarks} className="bg-gradient-to-r from-purple-600 to-indigo-600 text-white px-5 py-2 rounded-xl font-black text-[9px] shadow-lg hover:scale-105 transition-transform">✨ APPLY MAGIC FILL</button>
            </div>

            <div className="mb-3 flex flex-col md:flex-row md:items-center md:justify-between gap-2">
              <div>
                <p className="text-[9px] text-emerald-600 font-black">✓ SUBJECTS AUTO LOADED FROM TIMETABLE</p>
                <p className="text-[8px] text-slate-400 font-bold">Class: {cls} • Exam: {exam} • Student ID: {selectedStudentId || "Not selected"}</p>
              </div>
              <span className="text-[8px] bg-indigo-50 text-indigo-600 px-3 py-1 rounded-full font-black">{rows.length} SUBJECT(S)</span>
            </div>
            <div className="rounded-[20px] border-2 border-slate-50 overflow-hidden bg-slate-50/20 mb-8">
              <table className="w-full text-xs font-black uppercase italic">
                <thead className="bg-slate-100 text-slate-400">
                  <tr><th className="p-3 text-left">Subject</th><th className="p-3 text-center w-20">Total</th><th className="p-3 text-center w-24 text-indigo-600">Obt.</th><th className="p-3 w-8"></th></tr>
                </thead>
                <tbody className="divide-y divide-white">
                  {rows.length === 0 && (
                    <tr><td colSpan="4" className="p-8 text-center text-red-400 text-[10px]">IS CLASS KA SUBJECT TIMETABLE ME NAHI MILA.</td></tr>
                  )}
                  {rows.map((r, i) => (
                    <tr key={i}>
                      <td className="p-1"><input className="w-full p-2 bg-transparent outline-none font-black" value={r.subject} onChange={(e) => handleRowChange(i, "subject", e.target.value)} /></td>
                      <td className="p-1"><input type="number" className="w-full p-2 bg-transparent outline-none text-center" value={r.total} onChange={(e) => handleRowChange(i, "total", e.target.value)} /></td>
                      <td className="p-1"><input type="number" className="w-full p-2 bg-transparent outline-none text-center text-indigo-600 text-lg font-black" value={r.marks} onChange={(e) => handleRowChange(i, "marks", e.target.value)} /></td>
                      <td className="p-1 text-center"><button onClick={() => setRows(rows.filter((_, idx) => idx !== i))} className="text-red-200 hover:text-red-600">✕</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="flex gap-2">
              <button className="flex-1 bg-slate-100 py-4 rounded-2xl font-black shadow-sm" onClick={() => { setShowForm(false); setEditingId(null); }}>Close</button>
              <button disabled={loading} className="flex-[2] py-4 rounded-2xl bg-indigo-600 text-white font-black shadow-xl hover:bg-indigo-700" onClick={saveResult}>{loading ? "WAIT..." : "SAVE RESULT"}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
