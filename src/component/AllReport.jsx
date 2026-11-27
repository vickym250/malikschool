import React, { useEffect, useState } from 'react';
import { useParams, useNavigate, useSearchParams } from 'react-router-dom';
import { db } from '../firebase';
import { collection, query, where, getDocs, doc, getDoc } from 'firebase/firestore';

/* ---------- THEME (maroon + orange) ---------- */
const C = {
  maroon: '#7a2e12',
  orange: '#e8590c',
  bar: '#ffbf80',
  peach: '#fff0dc',
  yellow: '#fcd34d',
  grey: '#9ca3af',
};

const examDisplayNames = {
  'Quarterly': 'First Term',
  'Half-Yearly': 'Half Yearly',
  'Annual': 'Annual',
  'Pre-Board': 'Pre-Board',
};

// Grade Criteria
const GRADING_SCALE = [
  ['91% to 100%', 'A+', 'Excellent'],
  ['81% to 90%',  'A',  'Very Good'],
  ['71% to 80%',  'B+', 'Good'],
  ['61% to 70%',  'B',  'Above Average'],
  ['51% to 60%',  'C',  'Average'],
  ['40% to 50%',  'D',  'Satisfactory'],
  ['0 to 39%',    'E',  'Unsatisfactory'],
];

const getGrade = (pct) => {
  const p = Number(pct) || 0;
  if (p >= 91) return 'A+';
  if (p >= 81) return 'A';
  if (p >= 71) return 'B+';
  if (p >= 61) return 'B';
  if (p >= 51) return 'C';
  if (p >= 40) return 'D';
  return 'E';
};

// Remark box me hamesha ye 4 static remarks dikhenge (har ek ke aage khali square box)
const REMARKS = [
  'Shows potential, needs more consistent effort.',
  'Can do better with regular practice.',
  'Outstanding performance! Keep shining.',
  'Hard working and well behaved student.',
];

// Art ko pehchanne ke liye (Art me marks nahi, sirf grade)
const isArtSub = (name = '') =>
  ['art', 'arts', 'drawing', 'artcraft', 'artandcraft'].includes(
    String(name).toLowerCase().replace(/[^a-z]/g, '')
  );

// Report me "Math" ki jagah "Maths" dikhao
const subLabel = (name = '') =>
  ['math', 'maths', 'mathematics', 'mathematic'].includes(String(name).toLowerCase().replace(/[^a-z]/g, ''))
    ? 'Maths'
    : name;

// Address ko beech se 2 line me todo (word ke boundary pe)
const splitAddress = (addr = '') => {
  const words = String(addr).trim().split(/\s+/).filter(Boolean);
  if (words.length < 2) return [words.join(' ')];
  const total = words.join(' ').length;
  let best = 1, bestDiff = Infinity;
  for (let i = 1; i < words.length; i++) {
    const diff = Math.abs(words.slice(0, i).join(' ').length - total / 2);
    if (diff < bestDiff) { bestDiff = diff; best = i; }
  }
  return [words.slice(0, best).join(' '), words.slice(best).join(' ')];
};

const chunkIntoPairs = (arr) => {
  const pairs = [];
  for (let i = 0; i < arr.length; i += 2) pairs.push(arr.slice(i, i + 2));
  return pairs;
};

const fmtDate = (d) => {
  if (!d) return '---';
  if (typeof d?.toDate === 'function') d = d.toDate();
  const dt = new Date(d);
  if (isNaN(dt)) return String(d);
  return `${String(dt.getDate()).padStart(2, '0')}/${String(dt.getMonth() + 1).padStart(2, '0')}/${dt.getFullYear()}`;
};

export default function AllReport() {
  const { className, session } = useParams();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const examType = searchParams.get('exam') || 'Annual';

  // Annual report = Half-Yearly + Annual dono columns. Baaki exams = sirf ek column.
  const examCols = examType === 'Annual' ? ['Half-Yearly', 'Annual'] : [examType];

  const [data, setData] = useState([]);
  const [loading, setLoading] = useState(true);
  const [school, setSchool] = useState({
    name: 'Vivekanand Public Montessori School',
    address: 'Village & Post Mali Mainaha Dumriyaganj Siddharth Nagar Pin Code 272189',
    contact: '9415143875',
    website: 'vivekananda.in',
    logoUrl: '',
    sealUrl: '',
    signUrl: '',
  });

  useEffect(() => {
    let isMounted = true;
    const fetchResults = async () => {
      if (!className || !session) return;
      try {
        setLoading(true);
        const schoolSnap = await getDoc(doc(db, 'settings', 'schoolDetails'));
        if (schoolSnap.exists() && isMounted) setSchool((s) => ({ ...s, ...schoolSnap.data() }));

        const paramValue = className.toLowerCase().trim();
        const isClassRequest = paramValue.includes('class') || ['lkg', 'ukg', 'nursery'].includes(paramValue);
        const resultsRef = collection(db, 'examResults');

        const buildQuery = (exam) => {
          if (isClassRequest) {
            let dbClassName = className;
            if (className.startsWith('Class') && !className.includes(' ')) {
              dbClassName = className.replace('Class', 'Class ');
            } else if (!className.startsWith('Class') && !['lkg', 'ukg', 'nursery'].includes(paramValue)) {
              dbClassName = `Class ${className}`;
            }
            return query(resultsRef,
              where('className', '==', dbClassName),
              where('session', '==', session),
              where('exam', '==', exam),
              where('delete_at', '==', null));
          }
          return query(resultsRef,
            where('studentId', '==', className),
            where('session', '==', session),
            where('exam', '==', exam),
            where('delete_at', '==', null));
        };

        // Har exam ka data laao
        const perExam = {};
        for (const ex of examCols) {
          const snap = await getDocs(buildQuery(ex));
          perExam[ex] = [];
          snap.forEach((d) => perExam[ex].push({ id: d.id, ...d.data() }));
        }

        // Student-wise merge (studentId ya name se)
        const keyOf = (r) => r.studentId || r.name;
        const map = new Map();
        examCols.forEach((ex) => {
          perExam[ex].forEach((r) => {
            const k = keyOf(r);
            if (!map.has(k)) map.set(k, { ...r, exams: {} });
            map.get(k).exams[ex] = r.rows || [];
            // sabse latest exam ka student info rakho
            map.set(k, { ...map.get(k), ...r, exams: map.get(k).exams, id: map.get(k).id });
          });
        });

        const results = Array.from(map.values());

        // Attendance: April se September tak ka total (students/{id}.attendance[month])
        const attMonths = ['April', 'May', 'June', 'July', 'August', 'September'];
        await Promise.all(results.map(async (st) => {
          try {
            if (!st.studentId) return;
            const ss = await getDoc(doc(db, 'students', st.studentId));
            if (!ss.exists()) return;
            const att = ss.data().attendance || {};
            let p = 0, a = 0;
            attMonths.forEach((m) => { p += att[m]?.present || 0; a += att[m]?.absent || 0; });
            st.attPresent = p;
            st.attTotal = p + a;
            st.hasAtt = true;
          } catch (e) { console.error('Attendance fetch failed', e); }
        }));
        results.sort((a, b) => (parseInt(a.srNo) || 999) - (parseInt(b.srNo) || 999));
        if (isMounted) setData(results);
      } catch (error) {
        console.error('Error fetching data:', error);
      } finally {
        if (isMounted) setLoading(false);
      }
    };
    fetchResults();
    return () => { isMounted = false; };
    // eslint-disable-next-line
  }, [className, session, examType]);

  const handlePrint = () => window.print();
  const onClose = () => navigate(-1);

  if (loading) return (
    <div className="fixed inset-0 bg-zinc-900 flex flex-col items-center justify-center text-white italic">
      <div className="w-12 h-12 border-4 border-blue-500 border-t-transparent rounded-full animate-spin mb-4"></div>
      <p className="tracking-widest font-bold uppercase">Preparing Reports...</p>
    </div>
  );

  const pairs = chunkIntoPairs(data);
  const title = examType === 'Annual'
    ? 'ANNUAL REPORT CARD'
    : `${(examDisplayNames[examType] || examType).toUpperCase()} REPORT CARD`;

  /* ---------- ONE CARD ---------- */
  const renderCard = (student) => {
    // subjects ki list — pehle available exam ke order se
    const subjects = [];
    examCols.forEach((ex) => (student.exams[ex] || []).forEach((r) => {
      if (!subjects.includes(r.subject)) subjects.push(r.subject);
    }));

    const cell = (ex, sub) => (student.exams[ex] || []).find((r) => r.subject === sub);

    let colTotals = examCols.map(() => ({ max: 0, obt: 0 }));
    const tableRows = subjects.map((sub) => {
      // Art: sirf grade (saved A/B/C). Saved grade na ho to marks se criteria ke hisab se grade
      if (isArtSub(sub)) {
        const grades = examCols.map((ex) => {
          const r = cell(ex, sub);
          if (!r) return '-';
          if (r.grade) return r.grade;
          const mx = Number(r.total) || 0;
          return mx ? getGrade(((Number(r.marks) || 0) / mx) * 100) : '-';
        });
        const finalGrade = [...grades].reverse().find((g) => g !== '-') || '-';
        return { sub, isArt: true, grades, finalGrade };
      }
      let rowObt = 0;
      let rowMax = 0;
      const cols = examCols.map((ex, i) => {
        const r = cell(ex, sub);
        const max = Number(r?.total) || 0;
        const obt = Number(r?.marks) || 0;
        colTotals[i].max += max;
        colTotals[i].obt += obt;
        rowObt += obt;
        rowMax += max;
        return { max: r ? max : '-', obt: r ? obt : '-' };
      });
      const rowPct = rowMax ? (rowObt / rowMax) * 100 : 0;
      return { sub, cols, rowObt, rowPct };
    });

    const grandMax = colTotals.reduce((s, c) => s + c.max, 0);
    const grandObt = colTotals.reduce((s, c) => s + c.obt, 0);
    const percent = grandMax ? ((grandObt / grandMax) * 100) : 0;
    const passed = percent >= 33;

    // "Physical" ki jagah "Educational"
    const coScholastic = (student.coScholastic || [
      { name: 'Work Education', grade: 'A' },
      { name: 'Health & Educational', grade: 'A' },
      { name: 'Discipline', grade: 'A' },
    ]).map((c) => ({ ...c, name: String(c.name).replace(/Physical/i, 'Educational') }));

    const th = { background: C.maroon, color: '#fff' };

    return (
      <div key={student.id} className="report-card bg-white text-black flex flex-col overflow-hidden"
        style={{ border: `1.5px solid ${C.maroon}`, padding: '2.5mm', fontFamily: "'Roboto', 'Segoe UI', Arial, sans-serif" }}>
        <div className="flex flex-col h-full" style={{ border: `1px solid ${C.maroon}`, padding: '2mm' }}>

          {/* HEADER */}
          <div
            className="relative flex items-center justify-center flex-shrink-0"
            style={{
              background: `linear-gradient(90deg, ${C.maroon} 0%, #9a3d17 50%, ${C.maroon} 100%)`,
              color: '#fff',
              borderRadius: 4,
              padding: '2mm',
              minHeight: '22mm',
              WebkitPrintColorAdjust: 'exact',
              printColorAdjust: 'exact',
            }}
          >
            {/* Logo: left me, bada */}
            <div
              className="absolute flex items-center justify-center bg-white rounded-full overflow-hidden"
              style={{ left: '2mm', top: '50%', transform: 'translateY(-50%)', width: '20mm', height: '20mm', padding: '1mm' }}
            >
              {school.logoUrl && <img src={school.logoUrl} alt="Logo" className="w-full h-full object-contain" />}
            </div>

            {/* Naam 1 line + Address 2 line, center */}
            <div className="text-center leading-tight" style={{ paddingLeft: '22mm', paddingRight: '22mm', width: '100%' }}>
              <h1 className="font-black uppercase" style={{ fontSize: 18, whiteSpace: 'nowrap', letterSpacing: '0.2px' }}>
                {school.name}
              </h1>
              {splitAddress(school.address).map((line, i) => (
                <p key={i} className="font-bold uppercase" style={{ fontSize: 7.5, marginTop: i === 0 ? 2 : 0 }}>{line}</p>
              ))}
            </div>
          </div>

          {/* TITLE BAR */}
          <div className="text-center font-black mt-1.5 py-1 flex-shrink-0"
            style={{ background: C.bar, border: `1px solid ${C.maroon}`, color: C.maroon, fontSize: 10 }}>
            {title} - SESSION : {student.session}
          </div>

          {/* SR NO + ROLL NO */}
          <div className="flex items-center justify-between mt-2 flex-shrink-0">
            <div className="font-black" style={{ color: C.maroon, fontSize: 13 }}>SR. NO.: {student.srNo || '---'}</div>
            <div className="font-black px-3 py-0.5" style={{ background: C.yellow, border: `1.5px solid ${C.maroon}`, color: C.maroon, fontSize: 13 }}>
              ROLL NO.: {student.examRollNo || '---'}
            </div>
          </div>

          {/* STUDENT INFO */}
          <div className="flex gap-2 mt-1.5 flex-shrink-0" style={{ fontSize: 10 }}>
            <div className="flex-1">
              {[
                ['NAME:', student.name],
                ["FATHER'S NAME:", student.fatherName],
                ["MOTHER'S NAME:", student.motherName],
              ].map(([l, v]) => (
                <div key={l} className="flex py-[3px]" style={{ borderBottom: `1px dotted ${C.maroon}` }}>
                  <span className="font-bold w-[27mm] flex-shrink-0" style={{ color: C.maroon, fontSize: 6.5 }}>{l}</span>
                  <span className="font-bold uppercase">{v || '---'}</span>
                </div>
              ))}
              <div className="flex py-[3px]" style={{ borderBottom: `1px dotted ${C.maroon}` }}>
                <span className="font-bold w-[27mm] flex-shrink-0" style={{ color: C.maroon, fontSize: 6.5 }}>CLASS:</span>
                <span className="font-bold uppercase w-[22mm]">{(student.className || '').replace(/^Class\s*/i, '')}</span>
                <span className="font-bold mr-1" style={{ color: C.maroon, fontSize: 6.5 }}>D.O.B:</span>
                <span className="font-bold">{fmtDate(student.dob)}</span>
              </div>
              <div className="flex py-[3px]" style={{ borderBottom: `1px dotted ${C.maroon}` }}>
                <span className="font-bold w-[27mm] flex-shrink-0" style={{ color: C.maroon, fontSize: 6.5 }}>ADDRESS:</span>
                <span className="font-bold uppercase" style={{ fontSize: 7.5 }}>{student.address || '---'}</span>
              </div>
            </div>
          </div>

          {/* MARKS TABLE  (OBT pehle, MAX baad me) */}
          <table className="w-full mt-2 flex-shrink-0" style={{ borderCollapse: 'collapse', fontSize: 8, border: `1px solid ${C.maroon}` }}>
            <thead>
              <tr>
                <th rowSpan={2} className="px-1 w-6" style={th}>SN</th>
                <th rowSpan={2} className="px-1 text-left" style={th}>SUBJECTS</th>
                {examCols.map((ex) => (
                  <th key={ex} colSpan={2} className="py-0.5" style={th}>
                    {(examDisplayNames[ex] || ex).toUpperCase()}
                  </th>
                ))}
                <th rowSpan={2} className="px-1 w-[16mm]" style={{ background: C.orange, color: '#fff', borderLeft: '1px solid #fff', fontSize: 7 }}>PERCENT<br/>(%)</th>
                <th rowSpan={2} className="px-1 w-[14mm]" style={{ background: C.orange, color: '#fff', borderLeft: '1px solid #fff' }}>GRADE</th>
              </tr>
              <tr>
                {examCols.map((ex) => (
                  <React.Fragment key={ex}>
                    <th className="w-7" style={{ background: C.bar, color: C.maroon, fontSize: 6.5, border: `1px solid ${C.maroon}` }}>OBT</th>
                    <th className="w-7" style={{ background: C.bar, color: C.maroon, fontSize: 6.5, border: `1px solid ${C.maroon}` }}>MAX</th>
                  </React.Fragment>
                ))}
              </tr>
            </thead>
            <tbody>
              {tableRows.map((r, i) => r.isArt ? (
                <tr key={r.sub} style={{ borderBottom: `1px solid ${C.maroon}`, height: '5mm' }}>
                  <td className="text-center font-bold" style={{ fontSize: 7, borderRight: `1px solid ${C.maroon}` }}>{i + 1}</td>
                  <td className="px-1 font-bold uppercase" style={{ color: C.maroon, borderRight: `1px solid ${C.maroon}` }}>{subLabel(r.sub)}</td>
                  {/* Art: OBT me grade, MAX khali */}
                  {r.grades.map((g, j) => (
                    <React.Fragment key={j}>
                      <td className="text-center font-black" style={{ borderRight: `1px solid ${C.maroon}` }}>{g}</td>
                      <td style={{ borderRight: `1px solid ${C.maroon}` }}>&nbsp;</td>
                    </React.Fragment>
                  ))}
                  {/* Percent column khali */}
                  <td className="text-center" style={{ background: C.peach, borderLeft: `1px solid ${C.maroon}` }}>&nbsp;</td>
                  <td className="text-center font-black" style={{ background: C.peach, color: '#1d4ed8', borderLeft: `1px solid ${C.maroon}` }}>{r.finalGrade}</td>
                </tr>
              ) : (
                <tr key={r.sub} style={{ borderBottom: `1px solid ${C.maroon}`, height: '5mm' }}>
                  <td className="text-center font-bold" style={{ fontSize: 7, borderRight: `1px solid ${C.maroon}` }}>{i + 1}</td>
                  <td className="px-1 font-bold uppercase" style={{ color: C.maroon, borderRight: `1px solid ${C.maroon}` }}>{subLabel(r.sub)}</td>
                  {r.cols.map((c, j) => (
                    <React.Fragment key={j}>
                      <td className="text-center font-black" style={{ borderRight: `1px solid ${C.maroon}` }}>{c.obt}</td>
                      <td className="text-center" style={{ color: C.grey, borderRight: `1px solid ${C.maroon}` }}>{c.max}</td>
                    </React.Fragment>
                  ))}
                  <td className="text-center font-bold" style={{ background: C.peach, color: C.maroon, borderLeft: `1px solid ${C.maroon}` }}>{r.rowPct.toFixed(1)}%</td>
                  <td className="text-center font-black" style={{ background: C.peach, color: '#1d4ed8', borderLeft: `1px solid ${C.maroon}` }}>{getGrade(r.rowPct)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="font-black text-white" style={{ background: C.maroon, height: '6mm' }}>
                <td colSpan={2} className="text-right px-2">TOTAL</td>
                {colTotals.map((c, i) => (
                  <React.Fragment key={i}>
                    <td className="text-center">{c.obt}</td>
                    <td className="text-center">{c.max}</td>
                  </React.Fragment>
                ))}
                <td className="text-center" style={{ background: C.yellow, color: C.maroon, borderLeft: `1px solid ${C.maroon}` }}>{percent.toFixed(1)}%</td>
                <td className="text-center" style={{ background: C.yellow, color: C.maroon, borderLeft: `1px solid ${C.maroon}` }}>{getGrade(percent)}</td>
              </tr>
            </tfoot>
          </table>

          {/* PERCENTAGE / GRADE / RESULT */}
          <div className="grid grid-cols-5 gap-2 mt-2 flex-shrink-0">
            {[
              ['PERCENTAGE', `${percent.toFixed(2)}%`, C.maroon],
              ['GRADE', getGrade(percent), '#1d4ed8'],
              ['RESULT', passed ? 'PASSED' : 'FAILED', passed ? '#15803d' : '#b91c1c'],
              ['CLASS RANK', '\u00A0', C.orange],
              ['SCHOOL RANK', '\u00A0', C.orange],
            ].map(([l, v, col]) => (
              <div key={l} className="text-center py-1.5" style={{ background: C.peach, border: `1px solid ${C.maroon}`, borderRadius: 4 }}>
                <div className="font-bold" style={{ color: C.maroon, fontSize: 6.5 }}>{l}</div>
                <div className="font-black" style={{ color: col, fontSize: 10 }}>{v}</div>
              </div>
            ))}
          </div>

          {/* GRADE CRITERIA (left) + CO-SCHOLASTIC & REMARK (right) */}
          <div className="grid grid-cols-2 gap-2 mt-2 flex-shrink-0">
            {/* LEFT: GRADE CRITERIA */}
            <div className="self-start" style={{ border: `1px solid ${C.maroon}` }}>
              <div className="font-black text-center px-1 py-[1px]" style={{ background: C.maroon, color: '#fff', fontSize: 6.5 }}>
                GRADE CRITERIA
              </div>
              {GRADING_SCALE.map(([range, g, desc]) => (
                <div key={g} className="flex items-center font-bold"
                  style={{ fontSize: 6, lineHeight: '3.2mm', borderBottom: `1px solid ${C.maroon}` }}>
                  <span className="w-[20mm] text-center" style={{ borderRight: `1px solid ${C.maroon}` }}>{range}</span>
                  <span className="flex-1 px-1">{g} {desc}</span>
                </div>
              ))}
            </div>

            {/* RIGHT: CO-SCHOLASTIC + REMARK (bachi hui height me fit) */}
            <div className="flex flex-col gap-1">
              <div style={{ border: `1px solid ${C.maroon}` }}>
                <div className="font-black px-1 py-[1px]" style={{ background: C.maroon, color: '#fff', fontSize: 6.5 }}>CO-SCHOLASTIC</div>
                {coScholastic.map((c) => (
                  <div key={c.name} className="flex font-bold" style={{ fontSize: 7, lineHeight: '3.2mm', borderBottom: `1px solid ${C.maroon}` }}>
                    <span className="flex-1 px-1">{c.name}</span>
                    <span className="w-5 text-center" style={{ borderLeft: `1px solid ${C.maroon}` }}>{c.grade}</span>
                  </div>
                ))}
                <div className="flex font-bold" style={{ fontSize: 7, lineHeight: '3.2mm', background: C.peach }}>
                  <span className="flex-1 px-1">Attendance</span>
                  <span className="text-center px-1" style={{ borderLeft: `1px solid ${C.maroon}`, minWidth: '11mm' }}>
                    {student.hasAtt && student.attTotal > 0 ? `${((student.attPresent / student.attTotal) * 100).toFixed(1)}%` : '---'}
                  </span>
                </div>
              </div>

              {/* REMARK BOX - jitni jagah bache utna */}
              <div className="flex flex-col flex-1" style={{ border: `1px solid ${C.maroon}`, minHeight: '17mm' }}>
                <div className="font-black px-1 py-[1px]" style={{ background: C.maroon, color: '#fff', fontSize: 6.5 }}>REMARK</div>
                <div className="px-1 py-[2px] font-bold flex-1 flex flex-col justify-around" style={{ fontSize: 6.5 }}>
                  {REMARKS.map((rm) => (
                    <div key={rm} className="flex items-center gap-1">
                      {/* Khali square box - teacher sahi wale pe tick karega */}
                      <span
                        className="inline-flex items-center justify-center flex-shrink-0"
                        style={{ width: '3mm', height: '3mm', border: `1px solid ${C.maroon}`, fontSize: 7, lineHeight: 1 }}
                      >
                        {student.remark === rm ? '✓' : ''}
                      </span>
                      <span>{rm}</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>

          {/* SIGNATURES — bottom pe push, bada aur khula */}
          <div className="flex items-end justify-between mt-auto pt-4 px-2 flex-shrink-0">
            <div className="text-center" style={{ width: '36mm' }}>
              <div style={{ borderTop: `1px solid ${C.maroon}` }} />
              <div className="font-black mt-0.5" style={{ color: C.maroon, fontSize: 7 }}>CLASS TEACHER</div>
            </div>
            <div className="text-center" style={{ width: '36mm' }}>
              <div style={{ borderTop: `1px solid ${C.maroon}` }} />
              <div className="font-black mt-0.5" style={{ color: C.maroon, fontSize: 7 }}>PARENTS SIGN</div>
            </div>
            <div className="text-center" style={{ width: '42mm' }}>
              {school.signUrl && <img src={school.signUrl} alt="Sign" className="h-12 mx-auto object-contain" />}
              <div style={{ borderTop: `1px solid ${C.maroon}` }} />
              <div className="font-black mt-0.5" style={{ color: C.maroon, fontSize: 7 }}>PRINCIPAL/HEADMASTER</div>
            </div>
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="min-h-screen bg-zinc-800 p-4 md:p-10 overflow-y-auto">
      <style dangerouslySetInnerHTML={{ __html: `
        @import url('https://fonts.googleapis.com/css2?family=Roboto:wght@400;500;700;900&display=swap');
        @media print {
          body * { visibility: hidden !important; }
          #printable-area, #printable-area * { visibility: visible !important; }
          #printable-area { position: absolute !important; left: 0 !important; top: 0 !important; width: 100% !important; padding: 0 !important; margin: 0 !important; gap: 0 !important; }
          @page { size: A4 landscape; margin: 0; }
          .print-sheet {
            width: 297mm !important; height: 210mm !important; min-height: 0 !important;
            padding: 3mm !important; box-sizing: border-box !important;
            page-break-after: always !important; page-break-inside: avoid !important;
            background: white !important; display: flex !important; flex-direction: row !important;
            gap: 3mm !important; overflow: hidden !important; box-shadow: none !important;
            -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important;
          }
          .print-sheet:last-child { page-break-after: auto !important; }
          .report-card { width: 50% !important; height: 100% !important; max-height: 204mm !important; overflow: hidden !important; }
        }
      `}} />

      <div className="fixed bottom-10 right-10 flex flex-col gap-4 z-[1000] no-print">
        <button onClick={handlePrint} className="px-8 py-3 bg-emerald-600 text-white font-black rounded-full shadow-2xl border-2 border-white/20 hover:scale-105 transition-all">
          🖨️ PRINT {data.length === 1 ? 'REPORT' : `ALL (${data.length})`}
        </button>
        <button onClick={onClose} className="px-8 py-3 bg-white text-red-600 font-black rounded-full shadow-2xl border-2 border-red-100">
          CLOSE
        </button>
      </div>

      <div id="printable-area" className="w-full flex flex-col items-center gap-10">
        {data.length === 0 ? (
          <div className="text-white bg-zinc-900/50 p-10 rounded-xl text-center">
            <h2 className="text-2xl font-bold uppercase italic">No Result Found</h2>
            <p className="text-zinc-400">Please check the ID or Class name in the URL, or ensure {examType} data is not deleted.</p>
          </div>
        ) : (
          pairs.map((pair, pageIdx) => (
            <div key={pageIdx} className="print-sheet bg-zinc-100 shadow-2xl flex flex-row gap-4 p-4"
              style={{ width: '297mm', minHeight: '210mm' }}>
              {pair.map((student) => renderCard(student))}
            </div>
          ))
        )}
      </div>
    </div>
  );
}
