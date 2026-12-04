import { initializeApp } from "https://www.gstatic.com/firebasejs/12.18.0/firebase-app.js";
import {
  getFirestore, collection, doc, addDoc, updateDoc, deleteDoc, setDoc,
  getDoc, onSnapshot, query, orderBy, serverTimestamp, writeBatch
} from "https://www.gstatic.com/firebasejs/12.18.0/firebase-firestore.js";

const firebaseConfig = {
  apiKey: "AIzaSyCYV1L50m1ToBY8PvCgXd2UKG_ZbJkScjQ",
  authDomain: "auditform-e1c43.firebaseapp.com",
  projectId: "auditform-e1c43",
  storageBucket: "auditform-e1c43.firebasestorage.app",
  messagingSenderId: "991041543186",
  appId: "1:991041543186:web:ad0266b141b0768e814ccb"
};

const app = initializeApp(firebaseConfig);
const db = getFirestore(app);
const auditsCol = collection(db, "audits");

const blankRow = () => ({ category: '', parameter: '', constraint: '', remark: '' });

// Category -> list of {parameter, description, constraints[]}.
// Parameter options narrow based on the chosen Category; Constraint options narrow
// based on the chosen Parameter. Where no constraint list was provided (Safe and
// Secure), Constraint falls back to a free-text field for that category.
const AUDIT_TAXONOMY = {
  'Reliable': [
    {
      parameter: 'Irrelevant Solution',
      description: "The resolution should be tailored to the customer's needs and preferences. It should address the specific issue raised by the customer and provide information or assistance that is directly applicable to their situation.",
      constraints: ['No Opportunity', 'Did not understand the intent', 'Did not use the tool appropriately', 'Incorrect Information/Solution provided', 'Incorrect ticket creation', 'Incorrect workgroup/staging', 'Unnecessary endorsement']
    },
    {
      parameter: 'Incomplete Solution',
      description: "The resolution should fully address the customer's concern and provide a comprehensive solution. It should not leave any important questions unanswered or require the customer to seek further assistance for the same issue.",
      constraints: ['No Opportunity', 'Incomplete Information/Solution', 'Incomplete ticket components']
    },
    {
      parameter: 'Untimely Solution (ZTP)',
      description: 'The resolution should be provided in a timely manner, without unnecessary delays. Customers expect prompt responses to their inquiries and timely resolution of their issues to minimize inconvenience and frustration.',
      constraints: ['No Opportunity', 'Delayed ticket creation/staging', 'No ticket created']
    },
    {
      parameter: 'Unclear Solution',
      description: '',
      constraints: ['Sounded unconfident', 'Vague explanation', 'Did not involve the customer in an engaging experience']
    }
  ],
  'Personable': [
    {
      parameter: "Were there other agent factors observed that affected the customer's experience?",
      description: '',
      constraints: ['Poor Listening Skills', 'Customer Validation and Empathy Gap', 'Did not adjust the tone/pace to match the customer', "Did not adjust to the customer's language", 'Negative Words, Phrasing and Limitations', 'Unfriendly/discourteous/sarcastic', 'Sounded transactional or robotic']
    }
  ],
  'Safe and Secure': [
    {
      parameter: 'Did we follow the customer authentication process?',
      description: '',
      constraints: ['No Authentication', 'Unnecessary authentication', 'Did not decline for failed authentication', 'Incorrect/Untimely authentication', 'Incomplete authentication']
    },
    {
      parameter: 'Did we follow the data privacy policy?',
      description: '',
      constraints: ['Divulging Customer Information', 'Divulging internal company processes', 'Divulging internal personnel contacts/information', 'Did not deliver the Outbound Call Monitoring Spiel']
    },
    {
      parameter: 'Did we update the customer information in the tool?',
      description: '',
      constraints: ['Failed to update primary contact information', 'Failed to update secondary contact information']
    },
    {
      parameter: 'Did we follow the CSAT/NPS process?',
      description: '',
      constraints: ['Did not ask for the mobile number', 'Did not update the mobile number field', 'Did not follow the prescribed spiel', 'Did not offer CSAT (For non-Medallia LOBs)']
    },
    {
      parameter: 'Did we follow the system documentation process?',
      description: '',
      constraints: ['Did not document the interaction', 'Incorrect documentation', 'Incomplete documentation', 'Incomplete & Incorrect documentation']
    },
    {
      parameter: 'Did we follow the system tagging process?',
      description: 'Ensure correct & complete tagging in all applicable tools such as ESA, Salesforce, Premiere Daily Tracker, etc.',
      constraints: ['No Tagging', 'Incorrect tagging', 'Incomplete tagging', 'Incomplete & Incorrect tagging']
    },
    {
      parameter: 'Did we follow correct grammar, technical writing & the prescribed language?',
      description: '',
      constraints: ['Incorrect punctuation', 'Incorrect spelling', 'Incorrect capitalization', 'Grammar errors', 'Did not follow the prescribed language']
    },
    {
      parameter: 'Did the agent offer self-care help to the customer?',
      description: '',
      constraints: ['Did not offer Self Care Channel', 'Incomplete Self Care Channel', 'Irrelevant Self Care Channel']
    },
    {
      parameter: 'Did the agent upsell or cross-sell relevant products & services?',
      description: '',
      constraints: ['Did not offer upsell/cross sell', 'Irrelevant/Unnecessary product offered', 'Incomplete information']
    }
  ]
};

function paramEntriesFor(category) {
  return AUDIT_TAXONOMY[category] || [];
}

function constraintsFor(category, parameter) {
  const match = paramEntriesFor(category).find(e => e.parameter === parameter);
  return match ? match.constraints : [];
}

function descriptionFor(category, parameter) {
  const match = paramEntriesFor(category).find(e => e.parameter === parameter);
  return match ? match.description : '';
}

function optionsHtml(options, selected, placeholder) {
  let html = `<option value="" ${selected ? '' : 'selected'}>${escapeHtml(placeholder)}</option>`;
  options.forEach(opt => {
    html += `<option value="${escapeHtml(opt)}" ${opt === selected ? 'selected' : ''}>${escapeHtml(opt)}</option>`;
  });
  return html;
}

let rows = [blankRow()];
let currentAuditId = null;
let latestDraftDocs = [];
let latestDocs = []; // last snapshot from Firestore, kept for client-side search filtering

const DRAFT_KEY = 'auditDraftV1';
const LAST_PEOPLE_KEY = 'auditLastPeopleV1'; // remembers last-used team leader
const EVALUATOR_KEY = 'lockedEvaluatorNameV1'; // the evaluator's own name, set once and locked
const QA_FORM_LINK_KEY = 'qaFormLinkV1'; // URL of the separate QA audit form/tool
const SUBJECT_PREFIX_KEY = 'subjectPrefixV1'; // e.g. "Smart ES | PL Audit"
const rosterDocRef = doc(db, 'meta', 'roster');

let ROSTER = {}; // WIN ID -> { agentName, teamLeader }

function loadRosterFallbackFile() {
  fetch('roster.json')
    .then(r => r.ok ? r.json() : Promise.reject(new Error('roster.json not found')))
    .then(data => {
      ROSTER = data;
      updateRosterStatus(Object.keys(data).length, null, true);
    })
    .catch(err => {
      console.error('Could not load roster.json — WIN ID auto-fill will be unavailable.', err);
      updateRosterStatus(0, null, true);
    });
}

function updateRosterStatus(count, updatedAt, isFallbackFile) {
  const el = document.getElementById('rosterStatus');
  if (!el) return;
  if (!count) {
    el.textContent = 'No roster loaded — upload one below to enable WIN ID auto-fill.';
    return;
  }
  const when = updatedAt ? ` · updated ${updatedAt.toLocaleString()}` : '';
  el.textContent = isFallbackFile
    ? `${count} agents loaded (bundled roster file)${when}`
    : `${count} agents loaded${when}`;
}

// Roster lives in Firestore once someone uploads one via the button below, so future
// updates never require redeploying files — every tab picks it up live. Until then,
// fall back to the roster.json bundled with the site.
try {
  onSnapshot(rosterDocRef, snap => {
    if (snap.exists() && snap.data().entries) {
      const data = snap.data();
      ROSTER = data.entries;
      const updatedAt = data.updatedAt && data.updatedAt.toDate ? data.updatedAt.toDate() : null;
      updateRosterStatus(Object.keys(data.entries).length, updatedAt, false);
    } else {
      loadRosterFallbackFile();
    }
  }, err => {
    console.error('Could not subscribe to roster doc, falling back to roster.json', err);
    loadRosterFallbackFile();
  });
} catch (e) {
  console.error(e);
  loadRosterFallbackFile();
}

const rowsContainer = document.getElementById('rowsContainer');
const report = document.getElementById('report');
const savedListEl = document.getElementById('savedList');
const savedListWrapper = savedListEl.parentElement;
const savedAuditsModal = document.getElementById('savedAuditsModal');
const openSavedAuditsBtn = document.getElementById('openSavedAuditsBtn');
const closeSavedAuditsBtn = document.getElementById('closeSavedAuditsBtn');
const unsentBadge = document.getElementById('unsentBadge');

const deletedListEl = document.getElementById('deletedList');
const deletedAuditsModal = document.getElementById('deletedAuditsModal');
const openDeletedBtn = document.getElementById('openDeletedBtn');
const closeDeletedModalBtn = document.getElementById('closeDeletedModalBtn');
const deletedBadge = document.getElementById('deletedBadge');

const archivedListEl = document.getElementById('archivedList');
const archivedAuditsModal = document.getElementById('archivedAuditsModal');
const openArchivedBtn = document.getElementById('openArchivedBtn');
const closeArchivedModalBtn = document.getElementById('closeArchivedModalBtn');
const archivedBadge = document.getElementById('archivedBadge');

const summaryModal = document.getElementById('summaryModal');
const openSummaryBtn = document.getElementById('openSummaryBtn');
const closeSummaryModalBtn = document.getElementById('closeSummaryModalBtn');
const summaryContent = document.getElementById('summaryContent');
const copySummaryBtn = document.getElementById('copySummaryBtn');

function openSavedAuditsModal() {
  savedAuditsModal.style.display = 'flex';
  document.body.style.overflow = 'hidden';
}

function closeSavedAuditsModal() {
  savedAuditsModal.style.display = 'none';
  document.body.style.overflow = '';
}

function openDeletedModal() {
  deletedAuditsModal.style.display = 'flex';
  document.body.style.overflow = 'hidden';
}

function closeDeletedModal() {
  deletedAuditsModal.style.display = 'none';
  document.body.style.overflow = '';
}

function openArchivedModal() {
  archivedAuditsModal.style.display = 'flex';
  document.body.style.overflow = 'hidden';
}

function closeArchivedModal() {
  archivedAuditsModal.style.display = 'none';
  document.body.style.overflow = '';
}

function openSummaryModal() {
  summaryModal.style.display = 'flex';
  document.body.style.overflow = 'hidden';
  renderSummaryView();
}

function closeSummaryModal() {
  summaryModal.style.display = 'none';
  document.body.style.overflow = '';
}

openSavedAuditsBtn.addEventListener('click', openSavedAuditsModal);
closeSavedAuditsBtn.addEventListener('click', closeSavedAuditsModal);
savedAuditsModal.addEventListener('click', e => { if (e.target === savedAuditsModal) closeSavedAuditsModal(); });

openDeletedBtn.addEventListener('click', openDeletedModal);
closeDeletedModalBtn.addEventListener('click', closeDeletedModal);
deletedAuditsModal.addEventListener('click', e => { if (e.target === deletedAuditsModal) closeDeletedModal(); });

openArchivedBtn.addEventListener('click', openArchivedModal);
closeArchivedModalBtn.addEventListener('click', closeArchivedModal);
archivedAuditsModal.addEventListener('click', e => { if (e.target === archivedAuditsModal) closeArchivedModal(); });

openSummaryBtn.addEventListener('click', openSummaryModal);
closeSummaryModalBtn.addEventListener('click', closeSummaryModal);
summaryModal.addEventListener('click', e => { if (e.target === summaryModal) closeSummaryModal(); });

document.addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  if (savedAuditsModal.style.display === 'flex') closeSavedAuditsModal();
  if (deletedAuditsModal.style.display === 'flex') closeDeletedModal();
  if (archivedAuditsModal.style.display === 'flex') closeArchivedModal();
  if (draftsModal.style.display === 'flex') closeDraftsModal();
  if (summaryModal.style.display === 'flex') closeSummaryModal();
});
const statusMsg = document.getElementById('statusMsg');
const searchInput = document.getElementById('searchAudits');
const searchArchivedInput = document.getElementById('searchArchived');

// hdrAgent/hdrTL were removed — agentName and teamLeader are now the single source
// of truth for both the greeting and the detail table, so nothing has to be typed twice.
const headerFields = ['hdrWin', 'winId', 'ani', 'agentName', 'caseId', 'teamLeader', 'interactionDate', 'evaluator', 'evalDate'];

function saveDraft() {
  try {
    const draft = collectFormData();
    draft.currentAuditId = currentAuditId;
    localStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
  } catch (e) {
    console.error('Could not save draft', e);
  }
}

function loadDraft() {
  try {
    const raw = localStorage.getItem(DRAFT_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch (e) {
    console.error('Could not read draft', e);
    return null;
  }
}

function rememberPeople() {
  try {
    localStorage.setItem(LAST_PEOPLE_KEY, JSON.stringify({ teamLeader: val('teamLeader') }));
  } catch (e) { /* ignore */ }
}

function recallPeople() {
  try {
    const raw = localStorage.getItem(LAST_PEOPLE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch (e) {
    return null;
  }
}

/* ---------------- Evaluator name lock ---------------- */

const evaluatorInput = document.getElementById('evaluator');
const evaluatorLockBtn = document.getElementById('evaluatorLockBtn');

function applyEvaluatorLockState() {
  const saved = localStorage.getItem(EVALUATOR_KEY);
  if (saved) {
    evaluatorInput.value = saved;
    evaluatorInput.readOnly = true;
    evaluatorLockBtn.textContent = 'Edit';
  } else {
    evaluatorInput.readOnly = false;
    evaluatorLockBtn.textContent = 'Lock';
  }
}

evaluatorLockBtn.addEventListener('click', () => {
  if (evaluatorInput.readOnly) {
    // Unlock for editing.
    evaluatorInput.readOnly = false;
    evaluatorLockBtn.textContent = 'Lock';
    evaluatorInput.focus();
  } else {
    // Lock in whatever's typed.
    const name = evaluatorInput.value.trim();
    if (!name) {
      setStatus('Type your name before locking it', 'err');
      return;
    }
    localStorage.setItem(EVALUATOR_KEY, name);
    evaluatorInput.readOnly = true;
    evaluatorLockBtn.textContent = 'Edit';
    setStatus('Evaluator name locked', 'ok');
    render();
    saveDraft();
  }
});

// Retroactively pushes the current evaluator name onto every saved audit in Firestore,
// not just new ones going forward. Firestore batches cap at 500 writes, so large
// collections are split into chunks and committed one at a time.
document.getElementById('applyEvaluatorAllBtn').addEventListener('click', async () => {
  const name = val('evaluator').trim();
  if (!name) {
    setStatus('Type and lock a name first', 'err');
    return;
  }
  const activeDocs = latestDocs.filter(d => !d.data().deleted);
  if (!activeDocs.length) {
    setStatus('No saved audits to update', 'err');
    return;
  }
  const count = activeDocs.length;
  if (!confirm(`Update the evaluator name to "${name}" on all ${count} saved audit${count === 1 ? '' : 's'}? This cannot be undone.`)) {
    return;
  }

  setStatus(`Updating ${count} saved audits…`);
  try {
    const chunkSize = 450;
    for (let i = 0; i < activeDocs.length; i += chunkSize) {
      const chunk = activeDocs.slice(i, i + chunkSize);
      const batch = writeBatch(db);
      chunk.forEach(d => batch.update(doc(db, 'audits', d.id), { evaluator: name }));
      await batch.commit();
    }
    setStatus(`Updated evaluator name on ${count} saved audits`, 'ok');
  } catch (e) {
    console.error(e);
    setStatus('Failed to update all audits — try again', 'err');
  }
});

/* ---------------- QA form link ---------------- */

const qaFormLinkInput = document.getElementById('qaFormLink');
const qaFormLinkLockBtn = document.getElementById('qaFormLinkLockBtn');

function applyQaFormLinkState() {
  const saved = localStorage.getItem(QA_FORM_LINK_KEY);
  if (saved) {
    qaFormLinkInput.value = saved;
    qaFormLinkInput.readOnly = true;
    qaFormLinkLockBtn.textContent = 'Edit';
  } else {
    qaFormLinkInput.readOnly = false;
    qaFormLinkLockBtn.textContent = 'Lock';
  }
}

qaFormLinkLockBtn.addEventListener('click', () => {
  if (qaFormLinkInput.readOnly) {
    qaFormLinkInput.readOnly = false;
    qaFormLinkLockBtn.textContent = 'Lock';
    qaFormLinkInput.focus();
  } else {
    const link = qaFormLinkInput.value.trim();
    if (!link) {
      setStatus('Paste your QA form link before locking it', 'err');
      return;
    }
    localStorage.setItem(QA_FORM_LINK_KEY, link);
    qaFormLinkInput.readOnly = true;
    qaFormLinkLockBtn.textContent = 'Edit';
    setStatus('QA form link locked', 'ok');
  }
});

document.getElementById('openQaFormBtn').addEventListener('click', () => {
  const link = localStorage.getItem(QA_FORM_LINK_KEY);
  if (!link) {
    setStatus('Set your QA form link above first', 'err');
    return;
  }
  window.open(link, '_blank', 'noopener');
});

applyQaFormLinkState();

/* ---------------- Subject line ---------------- */

const subjectPrefixInput = document.getElementById('subjectPrefix');
const subjectPrefixLockBtn = document.getElementById('subjectPrefixLockBtn');

function applySubjectPrefixState() {
  const saved = localStorage.getItem(SUBJECT_PREFIX_KEY);
  if (saved) {
    subjectPrefixInput.value = saved;
    subjectPrefixInput.readOnly = true;
    subjectPrefixLockBtn.textContent = 'Edit';
  } else {
    subjectPrefixInput.readOnly = false;
    subjectPrefixLockBtn.textContent = 'Lock';
  }
}

subjectPrefixLockBtn.addEventListener('click', () => {
  if (subjectPrefixInput.readOnly) {
    subjectPrefixInput.readOnly = false;
    subjectPrefixLockBtn.textContent = 'Lock';
    subjectPrefixInput.focus();
  } else {
    const prefix = subjectPrefixInput.value.trim();
    if (!prefix) {
      setStatus('Type a subject prefix before locking it', 'err');
      return;
    }
    localStorage.setItem(SUBJECT_PREFIX_KEY, prefix);
    subjectPrefixInput.readOnly = true;
    subjectPrefixLockBtn.textContent = 'Edit';
    setStatus('Subject prefix locked', 'ok');
  }
});

applySubjectPrefixState();

// Builds e.g. "Smart ES | PL Audit | Enriquez, Samantha Nicole | WE0906" from the
// locked prefix plus whatever's currently in the form.
function buildSubjectLine() {
  const parts = [];
  const prefix = val('subjectPrefix').trim();
  if (prefix) parts.push(prefix);
  if (val('agentName').trim()) parts.push(val('agentName').trim());
  if (val('hdrWin').trim()) parts.push(val('hdrWin').trim());
  return parts.join(' | ');
}

document.getElementById('copySubjectBtn').addEventListener('click', async () => {
  const subject = buildSubjectLine();
  if (!subject) {
    setStatus('Fill in agent name / audit reference first', 'err');
    return;
  }
  try {
    await navigator.clipboard.writeText(subject);
    setStatus(`Copied subject: "${subject}"`, 'ok');
  } catch (e) {
    console.error(e);
    setStatus('Could not copy subject line', 'err');
  }
});

/* ---------------- Roster upload & sync ---------------- */

// Parses an uploaded .xlsx/.xls/.csv into { winId: { agentName, teamLeader } }.
// Looks across every sheet for one with the expected column headers, so the file
// doesn't have to be named or structured in any particular way beyond having those
// three columns somewhere.
function parseRosterFile(file) {
  return new Promise((resolve, reject) => {
    if (!window.XLSX) {
      reject(new Error('Spreadsheet library did not load'));
      return;
    }
    const reader = new FileReader();
    reader.onload = e => {
      try {
        const data = new Uint8Array(e.target.result);
        const workbook = XLSX.read(data, { type: 'array' });
        let rows = null;
        for (const sheetName of workbook.SheetNames) {
          const json = XLSX.utils.sheet_to_json(workbook.Sheets[sheetName], { defval: '' });
          if (json.length && 'Win ID' in json[0] && 'Employee Name' in json[0] && 'Supervisor Name' in json[0]) {
            rows = json;
            break;
          }
        }
        if (!rows) {
          reject(new Error('Could not find a sheet with "Win ID", "Employee Name", and "Supervisor Name" columns'));
          return;
        }
        const roster = {};
        rows.forEach(row => {
          const winId = String(row['Win ID']).trim();
          if (!winId) return;
          roster[winId] = {
            agentName: String(row['Employee Name'] || '').trim(),
            teamLeader: String(row['Supervisor Name'] || '').trim()
          };
        });
        resolve(roster);
      } catch (err) {
        reject(err);
      }
    };
    reader.onerror = () => reject(new Error('Could not read the file'));
    reader.readAsArrayBuffer(file);
  });
}

document.getElementById('uploadRosterBtn').addEventListener('click', () => {
  document.getElementById('rosterFileInput').click();
});

document.getElementById('rosterFileInput').addEventListener('change', async e => {
  const file = e.target.files[0];
  if (!file) return;
  setStatus('Reading roster file…');
  try {
    const parsedRoster = await parseRosterFile(file);
    const count = Object.keys(parsedRoster).length;
    if (!count) {
      setStatus('No valid rows found in that file', 'err');
      return;
    }
    if (!confirm(`Found ${count} agents in this file. Replace the current roster with it?`)) {
      return;
    }
    setStatus('Uploading roster…');
    await setDoc(rosterDocRef, { entries: parsedRoster, updatedAt: serverTimestamp(), count });
    setStatus(`Roster updated — ${count} agents loaded`, 'ok');
  } catch (err) {
    console.error(err);
    setStatus(err.message || 'Failed to upload roster', 'err');
  } finally {
    e.target.value = '';
  }
});

// Parses text copied straight out of Excel — tab-separated columns, one row per line —
// with no file, no spreadsheet library, and nothing that can be blocked by browser
// tracking-prevention settings. Assumes the standard column order used everywhere else
// in this app: Win ID, Employee Name, Supervisor Name. Skips a header row if present.
function parsePastedRoster(text) {
  const lines = text.split(/\r?\n/).map(l => l.trim()).filter(l => l.length > 0);
  if (!lines.length) return {};

  let startIdx = 0;
  const firstCols = lines[0].split('\t');
  if (firstCols.some(c => /win\s*id/i.test(c))) {
    startIdx = 1; // looks like a header row — skip it
  }

  const roster = {};
  for (let i = startIdx; i < lines.length; i++) {
    const cols = lines[i].split('\t');
    if (cols.length < 3) continue;
    const winId = (cols[0] || '').trim();
    const agentName = (cols[1] || '').trim();
    const teamLeader = (cols[2] || '').trim();
    if (!winId) continue;
    roster[winId] = { agentName, teamLeader };
  }
  return roster;
}

document.getElementById('updateRosterFromPasteBtn').addEventListener('click', async () => {
  const pasteArea = document.getElementById('rosterPasteArea');
  const text = pasteArea.value;
  if (!text.trim()) {
    setStatus('Paste roster data first', 'err');
    return;
  }

  const parsedRoster = parsePastedRoster(text);
  const count = Object.keys(parsedRoster).length;
  if (!count) {
    setStatus('No valid rows found — make sure it\'s Win ID, Employee Name, Supervisor Name in that order', 'err');
    return;
  }
  if (!confirm(`Found ${count} agents in the pasted data. Replace the current roster with this?`)) {
    return;
  }

  setStatus('Updating roster…');
  try {
    await setDoc(rosterDocRef, { entries: parsedRoster, updatedAt: serverTimestamp(), count });
    pasteArea.value = '';
    setStatus(`Roster updated — ${count} agents loaded`, 'ok');
  } catch (err) {
    console.error(err);
    setStatus(err.message || 'Failed to update roster', 'err');
  }
});

// Applies the current roster's team leader to every non-deleted saved audit whose
// WIN ID matches and whose stored team leader is out of date.
document.getElementById('syncTeamLeadersBtn').addEventListener('click', async () => {
  if (!Object.keys(ROSTER).length) {
    setStatus('Roster not loaded yet', 'err');
    return;
  }
  const candidates = latestDocs.filter(d => !d.data().deleted);
  const updates = [];
  candidates.forEach(d => {
    const data = d.data();
    const entry = ROSTER[data.winId];
    if (entry && entry.teamLeader && entry.teamLeader !== data.teamLeader) {
      updates.push({ id: d.id, teamLeader: entry.teamLeader });
    }
  });

  if (!updates.length) {
    setStatus('Every saved audit already matches the roster', 'ok');
    return;
  }
  if (!confirm(`Update team leader on ${updates.length} saved audit${updates.length === 1 ? '' : 's'} to match the roster? This cannot be undone.`)) {
    return;
  }

  setStatus(`Updating ${updates.length} audits…`);
  try {
    const chunkSize = 450;
    for (let i = 0; i < updates.length; i += chunkSize) {
      const chunk = updates.slice(i, i + chunkSize);
      const batch = writeBatch(db);
      chunk.forEach(u => batch.update(doc(db, 'audits', u.id), { teamLeader: u.teamLeader }));
      await batch.commit();
    }
    setStatus(`Updated team leader on ${updates.length} audits`, 'ok');
  } catch (e) {
    console.error(e);
    setStatus('Failed to sync team leaders — try again', 'err');
  }
});

/* ---------------- Floating preview (picture-in-picture) ---------------- */

const pipWindow = document.getElementById('pipWindow');
const pipHeader = document.getElementById('pipHeader');
const pipContent = document.getElementById('pipContent');
const pipTitle = document.getElementById('pipTitle');
const pipLiveBtn = document.getElementById('pipLiveBtn');
const pipMinimizeBtn = document.getElementById('pipMinimizeBtn');
const pipCloseBtn = document.getElementById('pipCloseBtn');
const togglePipBtn = document.getElementById('togglePipBtn');

// When true, the PiP is "pinned" to a specific saved audit (via the Load button) and
// should NOT be overwritten by whatever's currently in the main form — that's the whole
// point of viewing a past audit without disturbing what you're actively working on.
let pipPinned = false;

function syncPipContent() {
  if (pipWindow.style.display === 'none' || pipPinned) return;
  pipContent.innerHTML = report.innerHTML;
  // The floating window is a read-only mirror — editing still happens in the main preview/form.
  pipContent.querySelectorAll('[contenteditable]').forEach(el => el.removeAttribute('contenteditable'));
}

function openPip() {
  pipWindow.style.display = 'flex';
  syncPipContent();
}

function closePip() {
  pipWindow.style.display = 'none';
  pipPinned = false;
  pipLiveBtn.style.display = 'none';
  pipTitle.textContent = 'Preview';
}

// Shows a saved audit's report in the floating window as a static, read-only snapshot —
// separate from whatever's currently in the main form, so nothing you've typed gets lost.
async function viewAuditInPip(id) {
  setStatus('Loading preview…');
  try {
    const snap = await getDoc(doc(db, 'audits', id));
    if (!snap.exists()) {
      setStatus('That audit could not be found', 'err');
      return;
    }
    const data = snap.data();
    pipPinned = true;
    pipContent.innerHTML = buildStaticReportHtml(data);
    pipTitle.textContent = `WIN ${data.winId || '—'} (saved — not your current form)`;
    pipLiveBtn.style.display = 'inline-flex';
    pipWindow.style.display = 'flex';
    closeSavedAuditsModal();
    setStatus('Viewing saved audit — your current form is untouched', 'ok');
  } catch (e) {
    console.error(e);
    setStatus('Failed to load preview', 'err');
  }
}

togglePipBtn.addEventListener('click', () => {
  if (pipWindow.style.display === 'none') openPip(); else closePip();
});
pipCloseBtn.addEventListener('click', closePip);
pipLiveBtn.addEventListener('click', () => {
  pipPinned = false;
  pipLiveBtn.style.display = 'none';
  pipTitle.textContent = 'Preview';
  syncPipContent();
});
pipMinimizeBtn.addEventListener('click', () => {
  pipWindow.classList.toggle('minimized');
  pipMinimizeBtn.textContent = pipWindow.classList.contains('minimized') ? '□' : '–';
});

// Drag-to-move by the header, like a real picture-in-picture window.
let pipDragging = false, pipOffsetX = 0, pipOffsetY = 0;
pipHeader.addEventListener('mousedown', e => {
  if (e.target.closest('.pip-btn')) return;
  pipDragging = true;
  const rect = pipWindow.getBoundingClientRect();
  pipOffsetX = e.clientX - rect.left;
  pipOffsetY = e.clientY - rect.top;
  document.body.style.userSelect = 'none';
});
document.addEventListener('mousemove', e => {
  if (!pipDragging) return;
  pipWindow.style.left = `${e.clientX - pipOffsetX}px`;
  pipWindow.style.top = `${e.clientY - pipOffsetY}px`;
  pipWindow.style.right = 'auto';
  pipWindow.style.bottom = 'auto';
});
document.addEventListener('mouseup', () => {
  pipDragging = false;
  document.body.style.userSelect = '';
});

/* ---------------- Floating stats widget ---------------- */

const statsWidget = document.getElementById('statsWidget');
const statsHeader = document.getElementById('statsHeader');
const statsBody = document.getElementById('statsBody');
const statsCloseBtn = document.getElementById('statsCloseBtn');
const statsPopoutBtn = document.getElementById('statsPopoutBtn');
const toggleStatsBtn = document.getElementById('toggleStatsBtn');

let systemPipWindow = null; // set once a real OS-level PiP window is open

function computeStatsHtml() {
  const activeDocs = latestDocs.filter(d => !d.data().deleted && !d.data().archived);
  const total = activeDocs.length;
  const emailed = activeDocs.filter(d => d.data().emailSent).length;
  const logged = activeDocs.filter(d => d.data().loggedInQA).length;
  const archivedCount = latestDocs.filter(d => d.data().archived && !d.data().deleted).length;

  return `
    <div class="stats-row"><span class="stats-label">Active audits</span><span class="stats-value">${total}</span></div>
    <div class="stats-row"><span class="stats-label">Emailed</span><span class="stats-value">${emailed}/${total}</span></div>
    <div class="stats-row"><span class="stats-label">Logged in QA form</span><span class="stats-value">${logged}/${total}</span></div>
    <div class="stats-row"><span class="stats-label">Archived</span><span class="stats-value">${archivedCount}</span></div>
  `;
}

// Same content as computeStatsHtml, but every style is a `style="..."` attribute
// directly on the element instead of a class name. Three attempts at injecting a
// stylesheet into the popped-out Picture-in-Picture window (copied CSSOM, <link>,
// fetched-and-inlined <style>) all rendered unstyled, which points to that window
// type specifically not applying injected stylesheets. Inline styles are read by the
// browser as part of parsing the element itself, with no separate stylesheet step to
// fail — this is the last resort that should be unable to fail the same way.
// Modernized card look, but every single style is repeated on every individual
// element rather than relying on inheritance from a parent — so even if something
// about this window resets styling between elements, each row still carries its own
// complete, self-sufficient set of inline styles.
function computeStatsHtmlInline() {
  const activeDocs = latestDocs.filter(d => !d.data().deleted && !d.data().archived);
  const total = activeDocs.length;
  const emailed = activeDocs.filter(d => d.data().emailSent).length;
  const logged = activeDocs.filter(d => d.data().loggedInQA).length;
  const archivedCount = latestDocs.filter(d => d.data().archived && !d.data().deleted).length;

  const font = "font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;";
  const rowStyle = `display:flex;justify-content:space-between;align-items:center;padding:11px 14px;margin-bottom:8px;background-color:#f8fafc;border-radius:10px;border:1px solid #e2e8f0;${font}`;
  const labelStyle = `color:#64748b;font-size:13px;${font}`;
  const valueStyle = `font-weight:700;color:#4f46e5;font-size:15px;${font}`;

  const rows = [
    ['Active audits', total],
    ['Emailed', `${emailed}/${total}`],
    ['Logged in QA form', `${logged}/${total}`],
    ['Archived', archivedCount]
  ];

  return rows.map(([label, value]) =>
    `<div style="${rowStyle}"><span style="${labelStyle}">${label}</span><span style="${valueStyle}">${value}</span></div>`
  ).join('');
}

function updateStatsWidget() {
  if (statsWidget.style.display !== 'none') statsBody.innerHTML = computeStatsHtml();
  // If popped out into a real system window, keep that in sync too — it has its own
  // document, so it needs its content updated independently of the in-page widget.
  if (systemPipWindow) {
    const pipBody = systemPipWindow.document.getElementById('statsBodyPip');
    if (pipBody) pipBody.innerHTML = computeStatsHtmlInline();
  }
}

function openStats() {
  statsWidget.style.display = 'block';
  updateStatsWidget();
}

function closeStats() {
  statsWidget.style.display = 'none';
}

toggleStatsBtn.addEventListener('click', () => {
  if (systemPipWindow) {
    setStatus('Stats are already popped out in a floating window', 'ok');
    return;
  }
  if (statsWidget.style.display === 'none') openStats(); else closeStats();
});
statsCloseBtn.addEventListener('click', closeStats);

// Pops the stats out of the page entirely into a real, OS-level always-on-top window
// using the Document Picture-in-Picture API. Unlike the in-page floating widget, this
// window stays visible even if you switch tabs, minimize the browser, or work in a
// different app. Currently supported in Chrome and Edge only.
statsPopoutBtn.addEventListener('click', async () => {
  if (!('documentPictureInPicture' in window)) {
    setStatus('Popping out needs Chrome or Edge — not supported in this browser', 'err');
    return;
  }
  if (systemPipWindow) {
    setStatus('Already popped out', 'ok');
    return;
  }
  try {
    const pipWin = await documentPictureInPicture.requestWindow({ width: 260, height: 220 });

    pipWin.document.body.setAttribute('style', 'margin:0;padding:0;background-color:#ffffff;');

    const container = pipWin.document.createElement('div');
    container.id = 'statsBodyPip';
    container.setAttribute('style', 'padding:14px;background-color:#ffffff;');
    container.innerHTML = computeStatsHtmlInline();
    pipWin.document.body.appendChild(container);

    systemPipWindow = pipWin;
    closeStats(); // no need for the in-page widget while it's popped out

    pipWin.addEventListener('pagehide', () => {
      systemPipWindow = null;
    });

    setStatus('Popped out — stats will stay visible even outside this tab', 'ok');
  } catch (e) {
    console.error(e);
    setStatus('Could not pop out — try again', 'err');
  }
});

// Drag-to-move by the header, same pattern as the floating preview window.
let statsDragging = false, statsOffsetX = 0, statsOffsetY = 0;
statsHeader.addEventListener('mousedown', e => {
  if (e.target.closest('.pip-btn')) return;
  statsDragging = true;
  const rect = statsWidget.getBoundingClientRect();
  statsOffsetX = e.clientX - rect.left;
  statsOffsetY = e.clientY - rect.top;
  document.body.style.userSelect = 'none';
});
document.addEventListener('mousemove', e => {
  if (!statsDragging) return;
  statsWidget.style.left = `${e.clientX - statsOffsetX}px`;
  statsWidget.style.top = `${e.clientY - statsOffsetY}px`;
  statsWidget.style.right = 'auto';
  statsWidget.style.bottom = 'auto';
});
document.addEventListener('mouseup', () => {
  statsDragging = false;
  document.body.style.userSelect = '';
});

headerFields.forEach(id => document.getElementById(id).addEventListener('input', () => { render(); saveDraft(); }));

// Typing a WIN ID and clicking/tabbing away auto-fills Agent name & Team leader from the roster.
document.getElementById('winId').addEventListener('blur', () => {
  const id = val('winId').trim();
  if (!id) return;
  const entry = ROSTER[id];
  if (entry) {
    document.getElementById('agentName').value = entry.agentName || '';
    document.getElementById('teamLeader').value = entry.teamLeader || '';
    render();
    saveDraft();
    setStatus('Agent & team leader auto-filled from roster', 'ok');
  } else {
    setStatus('WIN ID not found in roster — enter agent details manually', 'err');
  }
});

// Enter moves to the next field instead of doing nothing, so a full row of details
// can be filled in without reaching for the mouse or hitting Tab repeatedly.
document.querySelectorAll('.field-grid input').forEach((el, idx, all) => {
  el.addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const next = all[idx + 1];
      if (next) next.focus(); else el.blur();
    }
  });
});

function escapeHtml(str) {
  return (str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// Outlook (desktop) renders pasted email content through Word's HTML engine, which
// ignores CSS like white-space:pre-wrap but does respect real <br> elements. Used only
// for the copy/paste output — the live preview relies on CSS pre-wrap instead, since
// converting to <br> there would break how contenteditable syncs edits back to data.
function escapeHtmlWithBreaks(str) {
  return escapeHtml(str).replace(/\r\n|\r|\n/g, '<br>');
}

function truncateText(str, maxLen) {
  const single = (str || '').replace(/\s+/g, ' ').trim();
  return single.length > maxLen ? single.slice(0, maxLen).trim() + '…' : single;
}

function setStatus(msg, kind) {
  statusMsg.textContent = msg;
  statusMsg.className = 'status' + (kind ? ' ' + kind : '');
  if (msg) {
    setTimeout(() => { if (statusMsg.textContent === msg) statusMsg.textContent = ''; }, 3500);
  }
}

function val(id) { return document.getElementById(id).value; }

function collectFormData() {
  const data = {};
  headerFields.forEach(id => data[id] = document.getElementById(id).value);
  data.rows = rows;
  return data;
}

function applyFormData(data) {
  headerFields.forEach(id => {
    if (id === 'evaluator') return; // evaluator stays locked to the current user, independent of loaded data
    document.getElementById(id).value = (id in data) ? (data[id] || '') : '';
  });
  rows = Array.isArray(data.rows) && data.rows.length ? JSON.parse(JSON.stringify(data.rows)) : [blankRow()];
  renderRowEditors();
  render();
}

function renderRowEditors() {
  rowsContainer.innerHTML = '';
  rows.forEach((row, i) => {
    const item = document.createElement('div');
    item.className = 'row-item';

    const paramEntries = paramEntriesFor(row.category);
    const paramOptions = paramEntries.map(e => e.parameter);
    const constraintOptions = constraintsFor(row.category, row.parameter);

    const constraintFieldHtml = constraintOptions.length
      ? `<select data-idx="${i}" data-key="constraint" class="row-select">${optionsHtml(constraintOptions, row.constraint, '-- Select constraint --')}</select>`
      : `<input data-idx="${i}" data-key="constraint" value="${escapeHtml(row.constraint)}" placeholder="Describe the constraint">`;

    item.innerHTML = `
      <div class="row-actions">
        <span>Finding ${i + 1}</span>
        <button class="btn btn-danger" type="button" data-remove="${i}">Remove</button>
      </div>
      <div class="field-grid">
        <div class="field">
          <label>Category</label>
          <select data-idx="${i}" data-key="category" class="row-select">${optionsHtml(Object.keys(AUDIT_TAXONOMY), row.category, '-- Select category --')}</select>
        </div>
        <div class="field">
          <label>Parameter</label>
          <select data-idx="${i}" data-key="parameter" class="row-select" ${row.category ? '' : 'disabled'}>${optionsHtml(paramOptions, row.parameter, '-- Select parameter --')}</select>
        </div>
        <div class="field"><label>Constraint</label>${constraintFieldHtml}</div>
      </div>
      <div class="field" style="margin-top:8px;">
        <label>Remark / narrative</label>
        <textarea data-idx="${i}" data-key="remark" style="min-height:80px;">${escapeHtml(row.remark)}</textarea>
      </div>
    `;
    rowsContainer.appendChild(item);
  });

  rowsContainer.querySelectorAll('select[data-key="category"]').forEach(el => {
    el.addEventListener('change', e => {
      const idx = e.target.getAttribute('data-idx');
      rows[idx].category = e.target.value;
      rows[idx].parameter = '';
      rows[idx].constraint = '';
      renderRowEditors();
      render();
      saveDraft();
    });
  });

  rowsContainer.querySelectorAll('select[data-key="parameter"]').forEach(el => {
    el.addEventListener('change', e => {
      const idx = e.target.getAttribute('data-idx');
      rows[idx].parameter = e.target.value;
      rows[idx].constraint = '';
      renderRowEditors();
      render();
      saveDraft();
    });
  });

  rowsContainer.querySelectorAll('[data-key="constraint"]').forEach(el => {
    const eventName = el.tagName === 'SELECT' ? 'change' : 'input';
    el.addEventListener(eventName, e => {
      const idx = e.target.getAttribute('data-idx');
      rows[idx].constraint = e.target.value;
      render();
      saveDraft();
    });
  });

  rowsContainer.querySelectorAll('[data-key="remark"]').forEach(el => {
    el.addEventListener('input', e => {
      const idx = e.target.getAttribute('data-idx');
      rows[idx].remark = e.target.value;
      render();
      saveDraft();
    });
  });

  rowsContainer.querySelectorAll('[data-remove]').forEach(btn => {
    btn.addEventListener('click', e => {
      const idx = parseInt(e.target.getAttribute('data-remove'));
      rows.splice(idx, 1);
      renderRowEditors();
      render();
      saveDraft();
    });
  });
}

document.getElementById('addRowBtn').addEventListener('click', () => {
  rows.push(blankRow());
  renderRowEditors();
  render();
  saveDraft();
});

function todayFormatted() {
  const d = new Date();
  return `${d.getMonth() + 1}/${d.getDate()}/${d.getFullYear()}`;
}

document.getElementById('newBtn').addEventListener('click', () => {
  currentAuditId = null;
  const remembered = recallPeople() || {};
  applyFormData({
    hdrWin: '', winId: '', ani: '', agentName: '', caseId: '',
    teamLeader: remembered.teamLeader || '',
    interactionDate: '',
    evalDate: todayFormatted(),
    rows: [blankRow()]
  });
  saveDraft();
  setStatus(remembered.teamLeader ? 'Started a blank audit (team leader carried over)' : 'Started a blank audit', 'ok');
});

document.getElementById('duplicateCurrentBtn').addEventListener('click', () => {
  currentAuditId = null; // next save creates a new document instead of overwriting
  saveDraft();
  setStatus('Duplicated — edit the details, then Save creates a new audit', 'ok');
});

document.getElementById('printBtn').addEventListener('click', () => window.print());

document.getElementById('copyBtn').addEventListener('click', async () => {
  render(); // make sure preview reflects the latest edits before copying
  const htmlContent = buildInlineStyledReport();
  const textContent = report.innerText;

  try {
    if (window.ClipboardItem) {
      const item = new ClipboardItem({
        'text/html': new Blob([htmlContent], { type: 'text/html' }),
        'text/plain': new Blob([textContent], { type: 'text/plain' })
      });
      await navigator.clipboard.write([item]);
    } else {
      await navigator.clipboard.writeText(textContent);
    }
    setStatus('Copied — paste it into an email or chat', 'ok');
  } catch (e) {
    console.error(e);
    try {
      await navigator.clipboard.writeText(textContent);
      setStatus('Copied as plain text', 'ok');
    } catch (e2) {
      setStatus('Could not copy — try selecting the preview manually', 'err');
    }
  }
});

// Paste targets (Gmail, Outlook, Slack, Teams, Word, Google Docs) don't load our stylesheet,
// and several of them also ignore CSS-only borders/backgrounds on tables unless the same
// thing is also set as an old HTML attribute (border=, bgcolor=). We set both so the
// formatting survives across the widest range of paste destinations.
// Finds runs of consecutive findings that share the same (non-blank) category, so the
// category cell can be rendered once with a rowspan instead of repeating on every row.
// Returns an array the same length as rowsArr: a positive number = "render this row's
// category cell with this rowspan", 0 = "skip the category cell, it's covered above".
// Computes rowspans for one column of an already-ordered row list: a positive number
// means "render this row's cell with this rowspan," 0 means "skip it, a cell above
// covers it." requireMatchKeys lets a column only merge when other columns (e.g.
// category) also match, so Parameter never merges across two different Categories.
function computeSpans(orderedRowsArr, keyName, requireMatchKeys = []) {
  const spans = new Array(orderedRowsArr.length).fill(0);
  let i = 0;
  while (i < orderedRowsArr.length) {
    let j = i;
    while (
      orderedRowsArr[i][keyName] &&
      j + 1 < orderedRowsArr.length &&
      orderedRowsArr[j + 1][keyName] === orderedRowsArr[i][keyName] &&
      requireMatchKeys.every(k => orderedRowsArr[j + 1][k] === orderedRowsArr[i][k])
    ) {
      j++;
    }
    spans[i] = j - i + 1;
    i = j + 1;
  }
  return spans;
}

// Returns the original array indices reordered so every row sharing a Category sits
// together, and within each Category, rows sharing a Parameter sit together too — even
// if they weren't added consecutively. Groups appear in the order they were first seen;
// a blank category/parameter never merges with another blank one. The Findings editor
// below the preview is unaffected — this only changes how the preview and copied report
// are laid out.
function groupedOrderByCategory(rowsArr) {
  const catKeys = [];
  const catGroups = {};
  rowsArr.forEach((r, idx) => {
    const key = r.category ? r.category : `__blank_cat_${idx}`;
    if (!(key in catGroups)) { catGroups[key] = []; catKeys.push(key); }
    catGroups[key].push(idx);
  });

  const order = [];
  catKeys.forEach(catKey => {
    const indices = catGroups[catKey];
    const paramKeys = [];
    const paramGroups = {};
    indices.forEach(idx => {
      const pKey = rowsArr[idx].parameter ? rowsArr[idx].parameter : `__blank_param_${idx}`;
      if (!(pKey in paramGroups)) { paramGroups[pKey] = []; paramKeys.push(pKey); }
      paramGroups[pKey].push(idx);
    });
    paramKeys.forEach(pKey => order.push(...paramGroups[pKey]));
  });
  return order;
}

// Renders a saved audit's report from its raw Firestore data — used for the "Load"
// (view-only) button in the saved-audits list, so viewing an old audit never touches
// whatever's currently in the live form/rows.
function buildStaticReportHtml(data) {
  const rowsForDoc = Array.isArray(data.rows) ? data.rows : [];
  const order = groupedOrderByCategory(rowsForDoc);
  const orderedRows = order.map(idx => rowsForDoc[idx]);
  const categorySpans = computeSpans(orderedRows, 'category');
  const parameterSpans = computeSpans(orderedRows, 'parameter', ['category']);

  const bodyRows = orderedRows.map((r, k) => {
    const categoryCell = categorySpans[k] > 0
      ? `<td class="cell-category static-cell"${categorySpans[k] > 1 ? ` rowspan="${categorySpans[k]}"` : ''}>${escapeHtml(r.category)}</td>`
      : '';
    const parameterCell = parameterSpans[k] > 0
      ? `<td class="cell-parameter static-cell"${parameterSpans[k] > 1 ? ` rowspan="${parameterSpans[k]}"` : ''}>${escapeHtml(r.parameter)}</td>`
      : '';
    return `
      <tr>
        ${categoryCell}
        ${parameterCell}
        <td class="cell-constraint">${escapeHtml(r.constraint)}</td>
        <td class="cell-remark">${escapeHtml(r.remark)}</td>
      </tr>
    `;
  }).join('');

  return `
    <p>Hi @${escapeHtml(data.agentName || '')},</p>
    <p>Please see below your audit ${escapeHtml(data.hdrWin || '')}. We encourage you to review the areas of opportunity highlighted, as these will support continuous improvement. Your acknowledgment will be sincerely appreciated.</p>
    <p>Hi TL @${escapeHtml(data.teamLeader || '')},</p>
    <p>Kindly help us coach the agent immediately to avoid the recurrence of the observed opportunity.</p>

    <table class="audit meta" style="margin-top:14px;">
      <tbody>
        <tr><td>WIN ID</td><td>${escapeHtml(data.winId || '')}</td><td>ANI/MIN</td><td style="font-weight:700;">${escapeHtml(data.ani || '')}</td></tr>
        <tr><td>Agent name</td><td>${escapeHtml(data.agentName || '')}</td><td>Call/case ID</td><td>${escapeHtml(data.caseId || '')}</td></tr>
        <tr><td>Team leader</td><td>${escapeHtml(data.teamLeader || '')}</td><td>Date and time of interaction</td><td>${escapeHtml(data.interactionDate || '')}</td></tr>
        <tr><td>Evaluator's name</td><td>${escapeHtml(data.evaluator || '')}</td><td>Evaluation date</td><td>${escapeHtml(data.evalDate || '')}</td></tr>
      </tbody>
    </table>

    <table class="audit body" style="margin-top:14px;">
      <thead>
        <tr><th>Category</th><th>Parameter</th><th>Constraint</th><th>Remark</th></tr>
      </thead>
      <tbody>
        ${bodyRows}
      </tbody>
    </table>
  `;
}

function buildInlineStyledReport() {
  const cellStyle = 'border:1px solid #8c8c8c;padding:8px 10px;vertical-align:top;font-size:13px;font-family:Calibri,Arial,sans-serif;';
  const greenCellStyle = cellStyle + 'background-color:#c6e0b4;font-weight:700;';
  const yellowHeaderStyle = cellStyle + 'background-color:#ffe699;font-weight:700;text-align:center;';
  const boldCellStyle = cellStyle + 'font-weight:700;';
  const categoryCellStyle = cellStyle + 'font-weight:700;text-align:center;vertical-align:middle;';
  const parameterCellStyle = cellStyle + 'text-align:center;text-transform:uppercase;vertical-align:middle;';
  const constraintCellStyle = cellStyle + 'text-align:center;vertical-align:middle;';
  const remarkCellStyle = cellStyle + 'white-space:pre-wrap;';
  const tableAttrs = 'border="1" cellpadding="8" cellspacing="0" bordercolor="#8c8c8c"';
  const tableStyle = 'border-collapse:collapse;border:1px solid #8c8c8c;width:100%;margin-top:14px;';
  const pStyle = 'margin:0 0 10px;line-height:1.5;font-family:Calibri,Arial,sans-serif;font-size:13.5px;color:#000;';

  const order = groupedOrderByCategory(rows);
  const orderedRows = order.map(idx => rows[idx]);
  const categorySpans = computeSpans(orderedRows, 'category');
  const parameterSpans = computeSpans(orderedRows, 'parameter', ['category']);
  const bodyRows = orderedRows.map((r, k) => {
    const categoryCell = categorySpans[k] > 0
      ? `<td ${tableAttrs} style="${categoryCellStyle}"${categorySpans[k] > 1 ? ` rowspan="${categorySpans[k]}"` : ''}>${escapeHtml(r.category)}</td>`
      : '';
    const parameterCell = parameterSpans[k] > 0
      ? `<td ${tableAttrs} style="${parameterCellStyle}"${parameterSpans[k] > 1 ? ` rowspan="${parameterSpans[k]}"` : ''}>${escapeHtml(r.parameter)}</td>`
      : '';
    return `
    <tr>
      ${categoryCell}
      ${parameterCell}
      <td ${tableAttrs} style="${constraintCellStyle}">${escapeHtml(r.constraint)}</td>
      <td ${tableAttrs} style="${remarkCellStyle}">${escapeHtmlWithBreaks(r.remark)}</td>
    </tr>
  `;
  }).join('');

  return `
    <p style="${pStyle}">Hi @${escapeHtml(val('agentName'))},</p>
    <p style="${pStyle}">Please see below your audit ${escapeHtml(val('hdrWin'))}. We encourage you to review the areas of opportunity highlighted, as these will support continuous improvement. Your acknowledgment will be sincerely appreciated.</p>
    <p style="${pStyle}">Hi TL @${escapeHtml(val('teamLeader'))},</p>
    <p style="${pStyle}">Kindly help us coach the agent immediately to avoid the recurrence of the observed opportunity.</p>

    <table ${tableAttrs} style="${tableStyle}">
      <tbody>
        <tr>
          <td ${tableAttrs} bgcolor="#c6e0b4" style="${greenCellStyle}">WIN ID</td>
          <td ${tableAttrs} style="${cellStyle}">${escapeHtml(val('winId'))}</td>
          <td ${tableAttrs} bgcolor="#c6e0b4" style="${greenCellStyle}">ANI/MIN</td>
          <td ${tableAttrs} style="${boldCellStyle}">${escapeHtml(val('ani'))}</td>
        </tr>
        <tr>
          <td ${tableAttrs} bgcolor="#c6e0b4" style="${greenCellStyle}">Agent name</td>
          <td ${tableAttrs} style="${cellStyle}">${escapeHtml(val('agentName'))}</td>
          <td ${tableAttrs} bgcolor="#c6e0b4" style="${greenCellStyle}">Call/case ID</td>
          <td ${tableAttrs} style="${cellStyle}">${escapeHtml(val('caseId'))}</td>
        </tr>
        <tr>
          <td ${tableAttrs} bgcolor="#c6e0b4" style="${greenCellStyle}">Team leader</td>
          <td ${tableAttrs} style="${cellStyle}">${escapeHtml(val('teamLeader'))}</td>
          <td ${tableAttrs} bgcolor="#c6e0b4" style="${greenCellStyle}">Date and time of interaction</td>
          <td ${tableAttrs} style="${cellStyle}">${escapeHtml(val('interactionDate'))}</td>
        </tr>
        <tr>
          <td ${tableAttrs} bgcolor="#c6e0b4" style="${greenCellStyle}">Evaluator's name</td>
          <td ${tableAttrs} style="${cellStyle}">${escapeHtml(val('evaluator'))}</td>
          <td ${tableAttrs} bgcolor="#c6e0b4" style="${greenCellStyle}">Evaluation date</td>
          <td ${tableAttrs} style="${cellStyle}">${escapeHtml(val('evalDate'))}</td>
        </tr>
      </tbody>
    </table>

    <table ${tableAttrs} style="${tableStyle}">
      <thead>
        <tr>
          <th ${tableAttrs} bgcolor="#ffe699" style="${yellowHeaderStyle}">Category</th>
          <th ${tableAttrs} bgcolor="#ffe699" style="${yellowHeaderStyle}">Parameter</th>
          <th ${tableAttrs} bgcolor="#ffe699" style="${yellowHeaderStyle}">Constraint</th>
          <th ${tableAttrs} bgcolor="#ffe699" style="${yellowHeaderStyle}">Remark</th>
        </tr>
      </thead>
      <tbody>
        ${bodyRows}
      </tbody>
    </table>
  `;
}

function render() {
  const order = groupedOrderByCategory(rows);
  const orderedRows = order.map(idx => rows[idx]);
  const categorySpans = computeSpans(orderedRows, 'category');
  const parameterSpans = computeSpans(orderedRows, 'parameter', ['category']);
  const bodyRows = orderedRows.map((r, k) => {
    const originalIdx = order[k]; // edits must still write back to the real position in `rows`
    const categoryCell = categorySpans[k] > 0
      ? `<td class="cell-category static-cell"${categorySpans[k] > 1 ? ` rowspan="${categorySpans[k]}"` : ''}>${escapeHtml(r.category)}</td>`
      : '';
    const parameterCell = parameterSpans[k] > 0
      ? `<td class="cell-parameter static-cell"${parameterSpans[k] > 1 ? ` rowspan="${parameterSpans[k]}"` : ''}>${escapeHtml(r.parameter)}</td>`
      : '';
    return `
    <tr>
      ${categoryCell}
      ${parameterCell}
      <td class="cell-constraint editable-cell" contenteditable="true" data-idx="${originalIdx}" data-key="constraint">${escapeHtml(r.constraint)}</td>
      <td class="cell-remark editable-cell" contenteditable="true" data-idx="${originalIdx}" data-key="remark">${escapeHtml(r.remark)}</td>
    </tr>
  `;
  }).join('');

  report.innerHTML = `
    <p>Hi @${escapeHtml(val('agentName'))},</p>
    <p>Please see below your audit ${escapeHtml(val('hdrWin'))}. We encourage you to review the areas of opportunity highlighted, as these will support continuous improvement. Your acknowledgment will be sincerely appreciated.</p>
    <p>Hi TL @${escapeHtml(val('teamLeader'))},</p>
    <p>Kindly help us coach the agent immediately to avoid the recurrence of the observed opportunity.</p>

    <table class="audit meta" style="margin-top:14px;">
      <tbody>
        <tr><td>WIN ID</td><td class="editable-cell" contenteditable="true" data-field="winId">${escapeHtml(val('winId'))}</td><td>ANI/MIN</td><td class="editable-cell" contenteditable="true" data-field="ani" style="font-weight:700;">${escapeHtml(val('ani'))}</td></tr>
        <tr><td>Agent name</td><td class="editable-cell" contenteditable="true" data-field="agentName">${escapeHtml(val('agentName'))}</td><td>Call/case ID</td><td class="editable-cell" contenteditable="true" data-field="caseId">${escapeHtml(val('caseId'))}</td></tr>
        <tr><td>Team leader</td><td class="editable-cell" contenteditable="true" data-field="teamLeader">${escapeHtml(val('teamLeader'))}</td><td>Date and time of interaction</td><td class="editable-cell" contenteditable="true" data-field="interactionDate">${escapeHtml(val('interactionDate'))}</td></tr>
        <tr><td>Evaluator's name</td><td class="editable-cell" contenteditable="true" data-field="evaluator">${escapeHtml(val('evaluator'))}</td><td>Evaluation date</td><td class="editable-cell" contenteditable="true" data-field="evalDate">${escapeHtml(val('evalDate'))}</td></tr>
      </tbody>
    </table>

    <table class="audit body" style="margin-top:14px;">
      <thead>
        <tr><th>Category</th><th>Parameter</th><th>Constraint</th><th>Remark</th></tr>
      </thead>
      <tbody>
        ${bodyRows}
      </tbody>
    </table>
  `;

  attachPreviewEditHandlers();
  syncPipContent();
}

// Lets people edit values directly in the preview table, not just the form above.
// Syncs back into the same form inputs / rows array so Save, Copy, and the draft
// all stay consistent no matter where the edit happened. Syncing on 'input' (not
// just 'blur') means a refresh mid-edit can't lose anything.
function attachPreviewEditHandlers() {
  report.querySelectorAll('[data-field]').forEach(cell => {
    cell.addEventListener('input', () => {
      const fieldId = cell.getAttribute('data-field');
      const input = document.getElementById(fieldId);
      if (input) input.value = cell.textContent;
      saveDraft();
    });
    cell.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); cell.blur(); }
    });
  });

  report.querySelectorAll('[data-idx][data-key]').forEach(cell => {
    cell.addEventListener('input', () => {
      const idx = cell.getAttribute('data-idx');
      const key = cell.getAttribute('data-key');
      rows[idx][key] = cell.textContent;
      saveDraft();
    });
    cell.addEventListener('blur', () => {
      // Full re-render of the row editors only on blur, so the row-editor panel
      // doesn't rebuild (and steal focus) on every keystroke.
      renderRowEditors();
    });
  });
}

// Extra safety net: force one last save if the tab closes or refreshes mid-edit.
window.addEventListener('beforeunload', saveDraft);

/* ---------------- Keyboard shortcuts ---------------- */

document.addEventListener('keydown', e => {
  const isSaveShortcut = (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's';
  if (isSaveShortcut) {
    e.preventDefault();
    document.getElementById('saveBtn').click();
  }
});

/* ---------------- Firestore backend ---------------- */

function matchesSearch(data, term) {
  if (!term) return true;
  const haystack = `${data.winId || ''} ${data.agentName || ''} ${data.caseId || ''} ${data.hdrWin || ''}`.toLowerCase();
  return haystack.includes(term);
}

function renderSavedListFromDocs(docs) {
  const activeDocs = docs.filter(d => !d.data().deleted && !d.data().archived);
  const term = (searchInput.value || '').trim().toLowerCase();
  const filtered = activeDocs.filter(d => matchesSearch(d.data(), term));

  const unsentCount = activeDocs.filter(d => !d.data().emailSent).length;
  const unloggedCount = activeDocs.filter(d => !d.data().loggedInQA).length;
  savedListWrapper.querySelector('.unsent-banner')?.remove();
  if (unsentCount > 0 || unloggedCount > 0) {
    const parts = [];
    if (unsentCount > 0) parts.push(unsentCount === 1 ? '1 audit not emailed' : `${unsentCount} audits not emailed`);
    if (unloggedCount > 0) parts.push(unloggedCount === 1 ? '1 audit not logged in the QA form' : `${unloggedCount} audits not logged in the QA form`);
    const banner = document.createElement('p');
    banner.className = 'unsent-banner';
    banner.textContent = `⚠ ${parts.join(' · ')}`;
    savedListWrapper.insertBefore(banner, savedListEl);
  }

  const badgeTotal = unsentCount + unloggedCount;
  if (badgeTotal > 0) {
    unsentBadge.textContent = badgeTotal;
    unsentBadge.style.display = 'inline-block';
  } else {
    unsentBadge.style.display = 'none';
  }

  if (!filtered.length) {
    savedListEl.innerHTML = activeDocs.length
      ? '<p class="empty-note">No saved audits match that search.</p>'
      : '<p class="empty-note">No saved audits yet. Fill in the form below and click "Save audit".</p>';
    return;
  }

  savedListEl.innerHTML = '';
  filtered.forEach(d => {
    const data = d.data();
    const sent = !!data.emailSent;
    const logged = !!data.loggedInQA;
    const item = document.createElement('div');
    item.className = 'saved-item';
    const savedAt = data.savedAt && data.savedAt.toDate ? data.savedAt.toDate().toLocaleString() : '';
    item.innerHTML = `
      <div class="meta-text">
        <div class="win">
          WIN ${escapeHtml(data.winId || '—')} · ${escapeHtml(data.agentName || 'Unnamed agent')}
          <span class="badge ${sent ? 'badge-sent' : 'badge-unsent'}">${sent ? '✓ Emailed' : '✉ Not emailed'}</span>
          <span class="badge ${logged ? 'badge-sent' : 'badge-unsent'}">${logged ? '✓ Logged' : '📝 Not logged'}</span>
        </div>
        <div class="sub">Case ${escapeHtml(data.caseId || '—')} · saved ${escapeHtml(savedAt)}</div>
      </div>
      <div class="saved-actions">
        <button class="btn" type="button" data-toggle-sent="${d.id}" data-sent="${sent}">${sent ? 'Mark not emailed' : 'Mark emailed'}</button>
        <button class="btn" type="button" data-toggle-logged="${d.id}" data-logged="${logged}">${logged ? 'Mark not logged' : 'Mark logged'}</button>
        <button class="btn" type="button" data-load="${d.id}" title="View without touching your current form">Load</button>
        <button class="btn" type="button" data-edit="${d.id}" title="Load into the form for editing — replaces what's currently in the form">Edit</button>
        <button class="btn" type="button" data-duplicate="${d.id}">Duplicate</button>
        <button class="btn btn-danger" type="button" data-delete="${d.id}">Delete</button>
      </div>
    `;
    savedListEl.appendChild(item);
  });

  savedListEl.querySelectorAll('[data-load]').forEach(btn => {
    btn.addEventListener('click', () => viewAuditInPip(btn.getAttribute('data-load')));
  });
  savedListEl.querySelectorAll('[data-edit]').forEach(btn => {
    btn.addEventListener('click', () => loadAudit(btn.getAttribute('data-edit')));
  });
  savedListEl.querySelectorAll('[data-duplicate]').forEach(btn => {
    btn.addEventListener('click', () => duplicateAudit(btn.getAttribute('data-duplicate')));
  });
  savedListEl.querySelectorAll('[data-delete]').forEach(btn => {
    btn.addEventListener('click', () => deleteAudit(btn.getAttribute('data-delete')));
  });
  savedListEl.querySelectorAll('[data-toggle-sent]').forEach(btn => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-toggle-sent');
      const currentlySent = btn.getAttribute('data-sent') === 'true';
      toggleEmailSent(id, currentlySent);
    });
  });
  savedListEl.querySelectorAll('[data-toggle-logged]').forEach(btn => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-toggle-logged');
      const currentlyLogged = btn.getAttribute('data-logged') === 'true';
      toggleLoggedInQA(id, currentlyLogged);
    });
  });
}

async function toggleEmailSent(id, currentlySent) {
  try {
    await updateDoc(doc(db, 'audits', id), { emailSent: !currentlySent });
    setStatus(currentlySent ? 'Marked as not emailed' : 'Marked as emailed', 'ok');
  } catch (e) {
    console.error(e);
    setStatus('Could not update email status', 'err');
  }
}

async function toggleLoggedInQA(id, currentlyLogged) {
  try {
    await updateDoc(doc(db, 'audits', id), { loggedInQA: !currentlyLogged });
    setStatus(currentlyLogged ? 'Marked as not logged' : 'Marked as logged in QA form', 'ok');
  } catch (e) {
    console.error(e);
    setStatus('Could not update QA log status', 'err');
  }
}

function renderDeletedListFromDocs(docs) {
  const deleted = docs.filter(d => d.data().deleted);

  deletedBadge.textContent = deleted.length;
  deletedBadge.style.display = deleted.length > 0 ? 'inline-block' : 'none';

  if (!deleted.length) {
    deletedListEl.innerHTML = '<p class="empty-note">Nothing here — anything you delete shows up in this list until you permanently remove it.</p>';
    return;
  }

  deletedListEl.innerHTML = '';
  deleted.forEach(d => {
    const data = d.data();
    const item = document.createElement('div');
    item.className = 'saved-item';
    const deletedAt = data.deletedAt && data.deletedAt.toDate ? data.deletedAt.toDate().toLocaleString() : '';
    item.innerHTML = `
      <div class="meta-text">
        <div class="win">WIN ${escapeHtml(data.winId || '—')} · ${escapeHtml(data.agentName || 'Unnamed agent')}</div>
        <div class="sub">Case ${escapeHtml(data.caseId || '—')} · deleted ${escapeHtml(deletedAt)}</div>
      </div>
      <div class="saved-actions">
        <button class="btn" type="button" data-restore="${d.id}">Restore</button>
        <button class="btn btn-danger" type="button" data-perm-delete="${d.id}">Delete permanently</button>
      </div>
    `;
    deletedListEl.appendChild(item);
  });

  deletedListEl.querySelectorAll('[data-restore]').forEach(btn => {
    btn.addEventListener('click', () => restoreAudit(btn.getAttribute('data-restore')));
  });
  deletedListEl.querySelectorAll('[data-perm-delete]').forEach(btn => {
    btn.addEventListener('click', () => permanentlyDeleteAudit(btn.getAttribute('data-perm-delete')));
  });
}

async function restoreAudit(id) {
  setStatus('Restoring…');
  try {
    await updateDoc(doc(db, 'audits', id), { deleted: false, deletedAt: null });
    setStatus('Restored to saved audits', 'ok');
  } catch (e) {
    console.error(e);
    setStatus('Failed to restore audit', 'err');
  }
}

async function permanentlyDeleteAudit(id) {
  if (!confirm('Permanently delete this audit? This cannot be undone.')) return;
  setStatus('Permanently deleting…');
  try {
    await deleteDoc(doc(db, 'audits', id));
    setStatus('Permanently deleted', 'ok');
  } catch (e) {
    console.error(e);
    setStatus('Failed to permanently delete', 'err');
  }
}

function renderArchivedListFromDocs(docs) {
  const allArchived = docs.filter(d => d.data().archived && !d.data().deleted);

  archivedBadge.textContent = allArchived.length;
  archivedBadge.style.display = allArchived.length > 0 ? 'inline-block' : 'none';

  const term = (searchArchivedInput.value || '').trim().toLowerCase();
  const archived = allArchived.filter(d => matchesSearch(d.data(), term));

  if (!archived.length) {
    archivedListEl.innerHTML = allArchived.length
      ? '<p class="empty-note">No archived audits match that search.</p>'
      : '<p class="empty-note">Nothing archived yet. Use "Archive all" in Saved audits to tuck away everything currently in your active list.</p>';
    return;
  }

  // Group by the literal Audit reference field (e.g. "WE0920") rather than a computed
  // week — your team already uses that field as the week-batch label itself, so this
  // matches how audits are actually organized instead of re-deriving it from a date.
  function auditReferenceSortKey(ref) {
    const match = ref.match(/(\d{4})\D*$/); // last 4 digits, e.g. "0920" from "WE0920"
    if (!match) return -Infinity;
    const month = parseInt(match[1].slice(0, 2), 10);
    const day = parseInt(match[1].slice(2, 4), 10);
    return (month >= 1 && month <= 12 && day >= 1 && day <= 31) ? month * 100 + day : -Infinity;
  }

  const groups = {};
  const groupMeta = [];
  archived.forEach(d => {
    const data = d.data();
    const ref = (data.hdrWin || '').trim();
    const label = ref || 'No audit reference';
    const sortKey = ref ? auditReferenceSortKey(ref) : -Infinity;
    if (!(label in groups)) {
      groups[label] = [];
      groupMeta.push({ label, sortKey });
    }
    groups[label].push(d);
  });
  // Most recent week first when the reference parses as a date-like MMDD; otherwise
  // falls back to alphabetical so nothing silently disappears from the ordering.
  groupMeta.sort((a, b) => (b.sortKey !== a.sortKey) ? b.sortKey - a.sortKey : b.label.localeCompare(a.label));

  archivedListEl.innerHTML = '';
  groupMeta.forEach((g, idx) => {
    const groupDocs = groups[g.label];
    const folderId = `archiveFolder${idx}`;
    const expanded = idx === 0; // only the most recent week opens automatically

    const folder = document.createElement('div');
    folder.className = 'archive-folder';
    folder.innerHTML = `
      <button type="button" class="folder-header" data-folder-toggle="${folderId}">
        <span class="folder-icon">📁</span>
        <span class="folder-label">${escapeHtml(g.label)}</span>
        <span class="folder-count">${groupDocs.length}</span>
        <span class="folder-chevron">${expanded ? '▾' : '▸'}</span>
      </button>
      <div class="folder-items" id="${folderId}" style="display:${expanded ? 'flex' : 'none'};"></div>
    `;
    archivedListEl.appendChild(folder);

    const itemsContainer = folder.querySelector('.folder-items');
    groupDocs.forEach(d => {
      const data = d.data();
      const archivedAtLabel = data.archivedAt && data.archivedAt.toDate
        ? data.archivedAt.toDate().toLocaleString()
        : '';
      const item = document.createElement('div');
      item.className = 'saved-item';
      item.innerHTML = `
        <div class="meta-text">
          <div class="win">WIN ${escapeHtml(data.winId || '—')} · ${escapeHtml(data.agentName || 'Unnamed agent')}</div>
          <div class="sub">Case ${escapeHtml(data.caseId || '—')} · archived ${escapeHtml(archivedAtLabel)}</div>
        </div>
        <div class="saved-actions">
          <button class="btn" type="button" data-view-archived="${d.id}">Load</button>
          <button class="btn" type="button" data-unarchive="${d.id}">Unarchive</button>
          <button class="btn btn-danger" type="button" data-delete-archived="${d.id}">Delete</button>
        </div>
      `;
      itemsContainer.appendChild(item);
    });
  });

  archivedListEl.querySelectorAll('[data-folder-toggle]').forEach(btn => {
    btn.addEventListener('click', () => {
      const target = document.getElementById(btn.getAttribute('data-folder-toggle'));
      const chevron = btn.querySelector('.folder-chevron');
      const isOpen = target.style.display !== 'none';
      target.style.display = isOpen ? 'none' : 'flex';
      chevron.textContent = isOpen ? '▸' : '▾';
    });
  });

  archivedListEl.querySelectorAll('[data-view-archived]').forEach(btn => {
    btn.addEventListener('click', () => viewAuditInPip(btn.getAttribute('data-view-archived')));
  });
  archivedListEl.querySelectorAll('[data-unarchive]').forEach(btn => {
    btn.addEventListener('click', () => unarchiveAudit(btn.getAttribute('data-unarchive')));
  });
  archivedListEl.querySelectorAll('[data-delete-archived]').forEach(btn => {
    btn.addEventListener('click', () => deleteAudit(btn.getAttribute('data-delete-archived')));
  });
}

/* ---------------- Weekly summary ---------------- */

function parseDateFlexible(str) {
  if (!str) return null;
  const d = new Date(str);
  return isNaN(d.getTime()) ? null : d;
}

// "Week ending" convention here is the Sunday that closes out the Mon–Sun week a date
// falls in. A date that's already a Sunday maps to itself.
function getWeekEndingDate(date) {
  const daysUntilSunday = (7 - date.getDay()) % 7;
  const weekEnd = new Date(date.getFullYear(), date.getMonth(), date.getDate() + daysUntilSunday);
  return weekEnd;
}

function formatWeekEndingLabel(date) {
  return `Week Ending ${date.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })}`;
}

// Tallies every finding row (across saved + archived, excluding deleted) into weekly
// buckets keyed off whichever date field is selected, broken down by exactly which
// category/parameter/constraint combination occurred, how many times, and which agents
// were behind each occurrence — so repeat agents within a week stand out.
function computeWeeklySummary(dateField) {
  const docsToUse = latestDocs.filter(d => !d.data().deleted);
  const weeks = {};

  docsToUse.forEach(d => {
    const data = d.data();
    const parsed = parseDateFlexible(data[dateField]);
    const agentName = (data.agentName || 'Unnamed agent').trim() || 'Unnamed agent';
    const rows = Array.isArray(data.rows) ? data.rows : [];

    rows.forEach(r => {
      if (!r.category && !r.parameter && !r.constraint) return; // skip fully blank findings

      let weekKey, weekLabel, sortKey;
      if (parsed) {
        const weekEnd = getWeekEndingDate(parsed);
        weekKey = weekEnd.getTime();
        weekLabel = formatWeekEndingLabel(weekEnd);
        sortKey = weekKey;
      } else {
        weekKey = 'unknown';
        weekLabel = 'Unknown week (date not recognized)';
        sortKey = -Infinity; // always sorts last
      }

      if (!weeks[weekKey]) weeks[weekKey] = { label: weekLabel, sortKey, total: 0, breakdown: {}, agentCounts: {} };
      const week = weeks[weekKey];
      week.total++;

      const key = `${r.category || '—'} | ${r.parameter || '—'} | ${r.constraint || '—'}`;
      if (!week.breakdown[key]) week.breakdown[key] = { count: 0, agentTally: {}, sampleRemark: '' };
      week.breakdown[key].count++;
      week.breakdown[key].agentTally[agentName] = (week.breakdown[key].agentTally[agentName] || 0) + 1;
      // Keep the longest remark seen for this finding as the representative example —
      // longer remarks tend to have the most useful context, without needing AI to pick one.
      const remarkText = (r.remark || '').trim();
      if (remarkText.length > week.breakdown[key].sampleRemark.length) {
        week.breakdown[key].sampleRemark = remarkText;
      }

      week.agentCounts[agentName] = (week.agentCounts[agentName] || 0) + 1;
    });
  });

  return Object.values(weeks).sort((a, b) => b.sortKey - a.sortKey);
}

// Renders a compact "Agent (2)" style list from an agent-name -> count map, sorted by
// count descending, used both under each finding and in the repeat-agents callout.
function formatAgentTally(tally, minCount) {
  return Object.entries(tally)
    .filter(([, count]) => count >= (minCount || 1))
    .sort((a, b) => b[1] - a[1])
    .map(([name, count]) => count > 1 ? `${name} (${count})` : name);
}

function getSelectedSummaryDateField() {
  const checked = document.querySelector('input[name="summaryDateField"]:checked');
  return checked ? checked.value : 'interactionDate';
}

function getSelectedSummaryViewMode() {
  const checked = document.querySelector('input[name="summaryViewMode"]:checked');
  return checked ? checked.value : 'topic';
}

// Same weekly buckets as the by-topic view, but organized the other way around: for
// each week, which agents showed up and exactly which topics/parameters they were
// each hit with. This is what actually answers "who got flagged for what, this week."
function computeWeeklyByAgent(dateField) {
  const docsToUse = latestDocs.filter(d => !d.data().deleted);
  const weeks = {};

  docsToUse.forEach(d => {
    const data = d.data();
    const parsed = parseDateFlexible(data[dateField]);
    const agentName = (data.agentName || 'Unnamed agent').trim() || 'Unnamed agent';
    const rows = Array.isArray(data.rows) ? data.rows : [];

    rows.forEach(r => {
      if (!r.category && !r.parameter && !r.constraint) return;

      let weekKey, weekLabel, sortKey;
      if (parsed) {
        const weekEnd = getWeekEndingDate(parsed);
        weekKey = weekEnd.getTime();
        weekLabel = formatWeekEndingLabel(weekEnd);
        sortKey = weekKey;
      } else {
        weekKey = 'unknown';
        weekLabel = 'Unknown week (date not recognized)';
        sortKey = -Infinity;
      }

      if (!weeks[weekKey]) weeks[weekKey] = { label: weekLabel, sortKey, agents: {} };
      const week = weeks[weekKey];

      if (!week.agents[agentName]) week.agents[agentName] = { total: 0, topics: {} };
      const agent = week.agents[agentName];
      agent.total++;

      const key = `${r.category || '—'} | ${r.parameter || '—'} | ${r.constraint || '—'}`;
      if (!agent.topics[key]) agent.topics[key] = { count: 0, sampleRemark: '' };
      agent.topics[key].count++;
      const remarkText = (r.remark || '').trim();
      if (remarkText.length > agent.topics[key].sampleRemark.length) {
        agent.topics[key].sampleRemark = remarkText;
      }
    });
  });

  return Object.values(weeks).sort((a, b) => b.sortKey - a.sortKey);
}

function renderWeeklyByAgent() {
  const dateField = getSelectedSummaryDateField();
  const weeks = computeWeeklyByAgent(dateField);

  if (!weeks.length) {
    summaryContent.innerHTML = '<p class="empty-note">No findings to summarize yet — save some audits with at least one finding first.</p>';
    return;
  }

  summaryContent.innerHTML = '';
  weeks.forEach((week, idx) => {
    const folderId = `agentFolder${idx}`;
    const expanded = idx === 0;
    // Agents with the most findings that week float to the top — repeat agents stand out naturally.
    const sortedAgents = Object.entries(week.agents).sort((a, b) => b[1].total - a[1].total);
    const weekTotal = sortedAgents.reduce((sum, [, a]) => sum + a.total, 0);

    const folder = document.createElement('div');
    folder.className = 'archive-folder';
    folder.innerHTML = `
      <button type="button" class="folder-header" data-summary-toggle="${folderId}">
        <span class="folder-icon">📅</span>
        <span class="folder-label">${escapeHtml(week.label)}</span>
        <span class="folder-count">${weekTotal}</span>
        <span class="folder-chevron">${expanded ? '▾' : '▸'}</span>
      </button>
      <div class="folder-items" id="${folderId}" style="display:${expanded ? 'flex' : 'none'};"></div>
    `;
    summaryContent.appendChild(folder);

    const itemsContainer = folder.querySelector('.folder-items');
    sortedAgents.forEach(([agentName, agent]) => {
      const isRepeat = agent.total > 1;
      const topicRows = Object.entries(agent.topics)
        .sort((a, b) => b[1].count - a[1].count)
        .map(([key, entry]) => {
          const [cat, param, constraint] = key.split(' | ');
          const exampleHtml = entry.sampleRemark
            ? `<div class="summary-example"><span class="summary-example-label">Example:</span> "${escapeHtml(truncateText(entry.sampleRemark, 160))}"</div>`
            : '';
          return `
            <div class="agent-topic-row">
              <div class="agent-topic-main">
                <span class="agent-topic-cat">${escapeHtml(cat)}</span>
                <span class="agent-topic-detail">${escapeHtml(param)} — ${escapeHtml(constraint)}</span>
              </div>
              <div class="summary-count">${entry.count}</div>
              ${exampleHtml}
            </div>
          `;
        }).join('');

      const card = document.createElement('div');
      card.className = 'agent-card';
      card.innerHTML = `
        <div class="agent-card-header">
          <span class="agent-name">${escapeHtml(agentName)}</span>
          ${isRepeat ? `<span class="badge badge-unsent">🔁 ${agent.total} findings</span>` : `<span class="agent-total">${agent.total} finding</span>`}
        </div>
        <div class="agent-topics">${topicRows}</div>
      `;
      itemsContainer.appendChild(card);
    });
  });

  summaryContent.querySelectorAll('[data-summary-toggle]').forEach(btn => {
    btn.addEventListener('click', () => {
      const target = document.getElementById(btn.getAttribute('data-summary-toggle'));
      const chevron = btn.querySelector('.folder-chevron');
      const isOpen = target.style.display !== 'none';
      target.style.display = isOpen ? 'none' : 'flex';
      chevron.textContent = isOpen ? '▸' : '▾';
    });
  });
}

// Single entry point that renders whichever view mode is currently selected.
function renderSummaryView() {
  if (getSelectedSummaryViewMode() === 'agent') {
    renderWeeklyByAgent();
    copySummaryBtn.style.display = 'none'; // plain-text export currently only covers the by-topic view
  } else {
    renderWeeklySummary();
    copySummaryBtn.style.display = '';
  }
}

function renderWeeklySummary() {
  const dateField = getSelectedSummaryDateField();
  const summary = computeWeeklySummary(dateField);

  if (!summary.length) {
    summaryContent.innerHTML = '<p class="empty-note">No findings to summarize yet — save some audits with at least one finding first.</p>';
    return;
  }

  summaryContent.innerHTML = '';
  summary.forEach((week, idx) => {
    const folderId = `summaryFolder${idx}`;
    const expanded = idx === 0;
    const sortedBreakdown = Object.entries(week.breakdown).sort((a, b) => b[1].count - a[1].count);
    const repeatAgents = formatAgentTally(week.agentCounts, 2); // agents with 2+ findings this week

    const folder = document.createElement('div');
    folder.className = 'archive-folder';

    const repeatHtml = repeatAgents.length
      ? `<div class="repeat-agents-banner">🔁 Repeat this week: ${repeatAgents.map(escapeHtml).join(', ')}</div>`
      : '';

    folder.innerHTML = `
      <button type="button" class="folder-header" data-summary-toggle="${folderId}">
        <span class="folder-icon">📅</span>
        <span class="folder-label">${escapeHtml(week.label)}</span>
        <span class="folder-count">${week.total}</span>
        <span class="folder-chevron">${expanded ? '▾' : '▸'}</span>
      </button>
      <div class="folder-items" id="${folderId}" style="display:${expanded ? 'flex' : 'none'};">${repeatHtml}</div>
    `;
    summaryContent.appendChild(folder);

    const itemsContainer = folder.querySelector('.folder-items');
    sortedBreakdown.forEach(([key, entry]) => {
      const [cat, param, constraint] = key.split(' | ');
      const agentList = formatAgentTally(entry.agentTally).join(', ');
      const exampleHtml = entry.sampleRemark
        ? `<div class="summary-example"><span class="summary-example-label">Example:</span> "${escapeHtml(truncateText(entry.sampleRemark, 180))}"</div>`
        : '';
      const item = document.createElement('div');
      item.className = 'summary-item';
      item.innerHTML = `
        <div class="summary-item-main">
          <div class="summary-item-text">
            <div class="summary-cat">${escapeHtml(cat)}</div>
            <div class="summary-detail">${escapeHtml(param)} — ${escapeHtml(constraint)}</div>
          </div>
          <div class="summary-count">${entry.count}</div>
        </div>
        ${exampleHtml}
        <div class="summary-agents">${escapeHtml(agentList)}</div>
      `;
      itemsContainer.appendChild(item);
    });
  });

  summaryContent.querySelectorAll('[data-summary-toggle]').forEach(btn => {
    btn.addEventListener('click', () => {
      const target = document.getElementById(btn.getAttribute('data-summary-toggle'));
      const chevron = btn.querySelector('.folder-chevron');
      const isOpen = target.style.display !== 'none';
      target.style.display = isOpen ? 'none' : 'flex';
      chevron.textContent = isOpen ? '▸' : '▾';
    });
  });
}

document.querySelectorAll('input[name="summaryDateField"], input[name="summaryViewMode"]').forEach(radio => {
  radio.addEventListener('change', renderSummaryView);
});

copySummaryBtn.addEventListener('click', async () => {
  const dateField = getSelectedSummaryDateField();
  const summary = computeWeeklySummary(dateField);
  if (!summary.length) {
    setStatus('Nothing to copy yet', 'err');
    return;
  }

  const lines = [];
  summary.forEach(week => {
    lines.push(`${week.label} (${week.total} total)`);

    const repeatAgents = formatAgentTally(week.agentCounts, 2);
    if (repeatAgents.length) {
      lines.push(`  Repeat this week: ${repeatAgents.join(', ')}`);
    }

    Object.entries(week.breakdown)
      .sort((a, b) => b[1].count - a[1].count)
      .forEach(([key, entry]) => {
        const [cat, param, constraint] = key.split(' | ');
        const agentList = formatAgentTally(entry.agentTally).join(', ');
        lines.push(`  ${cat} — ${param} — ${constraint}: ${entry.count}  [${agentList}]`);
        if (entry.sampleRemark) {
          lines.push(`    Example: "${truncateText(entry.sampleRemark, 220)}"`);
        }
      });
    lines.push('');
  });

  try {
    await navigator.clipboard.writeText(lines.join('\n').trim());
    setStatus('Summary copied as plain text', 'ok');
  } catch (e) {
    console.error(e);
    setStatus('Could not copy summary', 'err');
  }
});

// Compiles every finding's full remark (not truncated) with its agent/category/parameter/
// constraint context, grouped by week, alongside a ready-made instruction — paste the
// result into Claude, ChatGPT, or any AI chat to get a narrative "themed trends" report
// written from real remark text. This app can't safely call an AI itself (that would mean
// putting an API key in public website code, stealable by anyone who views the page
// source), so this is the safe way to get the same result using an AI chat you already have.
document.getElementById('copyForAiBtn').addEventListener('click', async () => {
  const dateField = getSelectedSummaryDateField();
  const docsToUse = latestDocs.filter(d => !d.data().deleted);
  const weeks = {};

  docsToUse.forEach(d => {
    const data = d.data();
    const parsed = parseDateFlexible(data[dateField]);
    const agentName = (data.agentName || 'Unnamed agent').trim() || 'Unnamed agent';
    const rows = Array.isArray(data.rows) ? data.rows : [];

    rows.forEach(r => {
      if (!r.category && !r.parameter && !r.constraint && !r.remark) return;
      let weekKey, weekLabel, sortKey;
      if (parsed) {
        const weekEnd = getWeekEndingDate(parsed);
        weekKey = weekEnd.getTime();
        weekLabel = formatWeekEndingLabel(weekEnd);
        sortKey = weekKey;
      } else {
        weekKey = 'unknown';
        weekLabel = 'Unknown week (date not recognized)';
        sortKey = -Infinity;
      }
      if (!weeks[weekKey]) weeks[weekKey] = { label: weekLabel, sortKey, items: [] };
      weeks[weekKey].items.push({
        agentName,
        category: r.category || '—',
        parameter: r.parameter || '—',
        constraint: r.constraint || '—',
        remark: (r.remark || '').replace(/\s+/g, ' ').trim()
      });
    });
  });

  const sortedWeeks = Object.values(weeks).sort((a, b) => b.sortKey - a.sortKey);
  if (!sortedWeeks.length) {
    setStatus('No findings to compile yet', 'err');
    return;
  }

  const lines = [];
  lines.push('Analyze the QA audit findings below and write a narrative report for each week ending, identifying systemic trends. Group related findings into clearly named themes (e.g., "CRM Documentation & Tagging Non-Compliance"), state how many of that week\'s findings exhibit each theme (e.g., "11/12 Cases"), and describe the specific behavior pattern using concrete details drawn from the remarks. Use bullet points with a bolded theme name followed by a colon and the description.');
  lines.push('');

  sortedWeeks.forEach(week => {
    lines.push(`=== ${week.label} (${week.items.length} findings) ===`);
    week.items.forEach((item, i) => {
      lines.push(`${i + 1}. Agent: ${item.agentName} | ${item.category} > ${item.parameter} > ${item.constraint}`);
      if (item.remark) lines.push(`   Remark: ${item.remark}`);
    });
    lines.push('');
  });

  try {
    await navigator.clipboard.writeText(lines.join('\n').trim());
    setStatus('Copied — paste into Claude, ChatGPT, or any AI chat to generate the report', 'ok');
  } catch (e) {
    console.error(e);
    setStatus('Could not copy', 'err');
  }
});

async function unarchiveAudit(id) {
  setStatus('Restoring to saved audits…');
  try {
    await updateDoc(doc(db, 'audits', id), { archived: false, archivedAt: null });
    setStatus('Moved back to saved audits', 'ok');
  } catch (e) {
    console.error(e);
    setStatus('Failed to unarchive audit', 'err');
  }
}

// Bulk-moves every currently active (non-deleted, non-archived) audit into storage.
document.getElementById('archiveAllBtn').addEventListener('click', async () => {
  const activeDocs = latestDocs.filter(d => !d.data().deleted && !d.data().archived);
  if (!activeDocs.length) {
    setStatus('No saved audits to archive', 'err');
    return;
  }
  const count = activeDocs.length;
  if (!confirm(`Archive all ${count} saved audit${count === 1 ? '' : 's'}? They'll move out of this list into Archived, and you can restore any of them anytime.`)) {
    return;
  }

  setStatus(`Archiving ${count} audits…`);
  try {
    const chunkSize = 450;
    for (let i = 0; i < activeDocs.length; i += chunkSize) {
      const chunk = activeDocs.slice(i, i + chunkSize);
      const batch = writeBatch(db);
      chunk.forEach(d => batch.update(doc(db, 'audits', d.id), { archived: true, archivedAt: serverTimestamp() }));
      await batch.commit();
    }
    setStatus(`Archived ${count} audits`, 'ok');
  } catch (e) {
    console.error(e);
    setStatus('Failed to archive all — try again', 'err');
  }
});

searchInput.addEventListener('input', () => renderSavedListFromDocs(latestDocs));
searchArchivedInput.addEventListener('input', () => renderArchivedListFromDocs(latestDocs));

// Live sync: any save/delete (from this tab or another) updates the list automatically.
try {
  const q = query(auditsCol, orderBy('savedAt', 'desc'));
  onSnapshot(q, snapshot => {
    // Drafts live in the same collection but are kept out of every list, stat and summary.
    latestDraftDocs = snapshot.docs.filter(d => d.data().draft && !d.data().deleted);
    latestDocs = snapshot.docs.filter(d => !d.data().draft);
    renderDraftsList();
    renderSavedListFromDocs(latestDocs);
    renderDeletedListFromDocs(latestDocs);
    renderArchivedListFromDocs(latestDocs);
    updateStatsWidget();
    if (summaryModal.style.display === 'flex') renderSummaryView();
  }, err => {
    console.error(err);
    savedListEl.innerHTML = '<p class="empty-note">Could not connect to Firestore. Check your config and security rules.</p>';
  });
} catch (e) {
  console.error(e);
  savedListEl.innerHTML = '<p class="empty-note">Could not connect to Firestore.</p>';
}

async function loadAudit(id) {
  setStatus('Loading…');
  try {
    const snap = await getDoc(doc(db, 'audits', id));
    if (!snap.exists()) {
      setStatus('That audit could not be found', 'err');
      return;
    }
    currentAuditId = id;
    applyFormData(snap.data());
    saveDraft();
    closeSavedAuditsModal();
    setStatus('Loaded into the form for editing', 'ok');
  } catch (e) {
    console.error(e);
    setStatus('Failed to load audit', 'err');
  }
}

// Pulls a saved audit's full details into the form as an unsaved draft (currentAuditId
// stays null), so the next Save creates a brand-new document instead of overwriting it.
async function duplicateAudit(id) {
  setStatus('Duplicating…');
  try {
    const snap = await getDoc(doc(db, 'audits', id));
    if (!snap.exists()) {
      setStatus('That audit could not be found', 'err');
      return;
    }
    currentAuditId = null;
    applyFormData(snap.data());
    saveDraft();
    closeSavedAuditsModal();
    setStatus('Duplicated as a new draft — edit and Save', 'ok');
  } catch (e) {
    console.error(e);
    setStatus('Failed to duplicate audit', 'err');
  }
}

async function deleteAudit(id) {
  if (!confirm('Move this audit to Deleted? You can restore it from the Deleted list later.')) return;
  setStatus('Deleting…');
  try {
    await updateDoc(doc(db, 'audits', id), { deleted: true, deletedAt: serverTimestamp() });
    if (currentAuditId === id) currentAuditId = null;
    setStatus('Moved to Deleted', 'ok');
  } catch (e) {
    console.error(e);
    setStatus('Failed to delete audit', 'err');
  }
}

document.getElementById('saveBtn').addEventListener('click', async () => {
  const winIdVal = val('winId').trim();
  if (!winIdVal) {
    setStatus('Enter a WIN ID before saving', 'err');
    return;
  }

  const saveBtn = document.getElementById('saveBtn');
  saveBtn.disabled = true;
  setStatus('Saving…');

  try {
    const data = collectFormData();
    data.savedAt = serverTimestamp();

    if (currentAuditId && latestDraftDocs.some(d => d.id === currentAuditId)) {
      // Finalising a parked draft: it becomes a normal, not-yet-sent audit.
      data.draft = false;
      data.draftedAt = null;
      data.emailSent = false;
      data.loggedInQA = false;
      await updateDoc(doc(db, 'audits', currentAuditId), data);
    } else if (currentAuditId) {
      await updateDoc(doc(db, 'audits', currentAuditId), data);
    } else {
      data.emailSent = false; // new audits always start as not-yet-sent
      data.loggedInQA = false; // and not-yet-logged in the separate QA form
      const ref = await addDoc(auditsCol, data);
      currentAuditId = ref.id;
    }
    rememberPeople();
    saveDraft();
    setStatus('Saved', 'ok');
  } catch (e) {
    console.error(e);
    setStatus('Failed to save — try again', 'err');
  } finally {
    saveBtn.disabled = false;
  }
});


/* ---------------- Drafts ---------------- */
const draftsModal = document.getElementById('draftsModal');
const draftsListEl = document.getElementById('draftsList');
const draftsBadge = document.getElementById('draftsBadge');

function openDraftsModal() { draftsModal.style.display = 'flex'; document.body.style.overflow = 'hidden'; }
function closeDraftsModal() { draftsModal.style.display = 'none'; document.body.style.overflow = ''; }
document.getElementById('openDraftsBtn').addEventListener('click', openDraftsModal);
document.getElementById('closeDraftsModalBtn').addEventListener('click', closeDraftsModal);
draftsModal.addEventListener('click', e => { if (e.target === draftsModal) closeDraftsModal(); });

function formHasContent() {
  const d = collectFormData();
  return ['winId', 'ani', 'agentName', 'caseId', 'interactionDate'].some(k => (d[k] || '').trim())
    || (d.rows || []).some(r => (r.category || r.parameter || r.constraint || r.remark || '').trim());
}

function startBlankForm() {
  const remembered = recallPeople() || {};
  applyFormData({
    hdrWin: val('hdrWin'), winId: '', ani: '', agentName: '', caseId: '',
    teamLeader: remembered.teamLeader || '',
    interactionDate: '', evalDate: todayFormatted(), rows: [blankRow()]
  });
}

document.getElementById('saveDraftBtn').addEventListener('click', async () => {
  if (!formHasContent()) { setStatus('Nothing to put in drafts yet', 'err'); return; }
  const btn = document.getElementById('saveDraftBtn');
  btn.disabled = true;
  setStatus('Saving draft…');
  try {
    const data = collectFormData();
    data.draft = true;
    data.draftedAt = serverTimestamp();
    data.savedAt = serverTimestamp();
    const isExistingDraft = currentAuditId && latestDraftDocs.some(d => d.id === currentAuditId);
    if (isExistingDraft) {
      await updateDoc(doc(db, 'audits', currentAuditId), data);
    } else if (currentAuditId) {
      // Already a real saved audit — park a copy instead of turning the saved one into a draft.
      data.emailSent = false; data.loggedInQA = false;
      await addDoc(auditsCol, data);
    } else {
      data.emailSent = false; data.loggedInQA = false;
      await addDoc(auditsCol, data);
    }
    currentAuditId = null;
    startBlankForm();
    saveDraft();
    setStatus('Saved to Drafts — form is ready for the next audit', 'ok');
  } catch (e) {
    console.error(e);
    setStatus('Failed to save draft — try again', 'err');
  } finally {
    btn.disabled = false;
  }
});

function renderDraftsList() {
  draftsBadge.textContent = latestDraftDocs.length;
  draftsBadge.style.display = latestDraftDocs.length ? 'inline-block' : 'none';
  if (!latestDraftDocs.length) {
    draftsListEl.innerHTML = '<p class="empty-note">No drafts. Use "Save as draft" to park an audit and come back to it later.</p>';
    return;
  }
  const sorted = [...latestDraftDocs].sort((a, b) => {
    const ta = a.data().draftedAt && a.data().draftedAt.toMillis ? a.data().draftedAt.toMillis() : Infinity;
    const tb = b.data().draftedAt && b.data().draftedAt.toMillis ? b.data().draftedAt.toMillis() : Infinity;
    return tb - ta;
  });
  draftsListEl.innerHTML = '';
  sorted.forEach(d => {
    const data = d.data();
    const when = data.draftedAt && data.draftedAt.toDate ? data.draftedAt.toDate().toLocaleString() : 'just now';
    const n = Array.isArray(data.rows) ? data.rows.filter(r => (r.category || r.parameter || r.remark || '').trim()).length : 0;
    const item = document.createElement('div');
    item.className = 'saved-item';
    item.innerHTML = `
      <div class="meta-text">
        <div class="win">${escapeHtml(data.winId || '(no WIN ID)')} — ${escapeHtml(data.agentName || 'No agent yet')} <span class="badge badge-unsent">Draft</span></div>
        <div class="sub">${n} finding${n === 1 ? '' : 's'} · Case ${escapeHtml(data.caseId || '—')} · parked ${escapeHtml(when)}</div>
      </div>
      <div class="saved-actions">
        <button class="btn" type="button" data-resume-draft="${d.id}">Resume</button>
        <button class="btn btn-danger" type="button" data-discard-draft="${d.id}">Discard</button>
      </div>`;
    draftsListEl.appendChild(item);
  });
  draftsListEl.querySelectorAll('[data-resume-draft]').forEach(b =>
    b.addEventListener('click', () => resumeDraft(b.getAttribute('data-resume-draft'))));
  draftsListEl.querySelectorAll('[data-discard-draft]').forEach(b =>
    b.addEventListener('click', () => discardDraft(b.getAttribute('data-discard-draft'))));
}

function resumeDraft(id) {
  const d = latestDraftDocs.find(x => x.id === id);
  if (!d) { setStatus('That draft could not be found', 'err'); return; }
  if (formHasContent() && !confirm('The form has an audit you haven\'t saved. Resume this draft anyway and replace what\'s on screen?\n\n(Tip: Cancel, then click "Save as draft" first to park it.)')) return;
  currentAuditId = id;
  applyFormData(d.data());
  saveDraft();
  closeDraftsModal();
  setStatus('Draft resumed — Save audit when it\'s done', 'ok');
}

async function discardDraft(id) {
  if (!confirm('Permanently discard this draft?')) return;
  try {
    await deleteDoc(doc(db, 'audits', id));
    if (currentAuditId === id) currentAuditId = null;
    setStatus('Draft discarded', 'ok');
  } catch (e) {
    console.error(e);
    setStatus('Failed to discard draft', 'err');
  }
}


/* ---------------- Mark emailed / logged from the action bar ---------------- */
const markSentBtn = document.getElementById('markSentBtn');
const markLoggedBtn = document.getElementById('markLoggedBtn');

function currentSavedDoc() {
  return currentAuditId ? latestDocs.find(d => d.id === currentAuditId) : null;
}

function refreshMarkButtons() {
  const d = currentSavedDoc();
  const data = d ? d.data() : null;
  markSentBtn.textContent = data && data.emailSent ? '✓ Emailed (undo)' : 'Mark emailed';
  markLoggedBtn.textContent = data && data.loggedInQA ? '✓ Logged (undo)' : 'Mark logged';
  markSentBtn.classList.toggle('btn-done', !!(data && data.emailSent));
  markLoggedBtn.classList.toggle('btn-done', !!(data && data.loggedInQA));
}

markSentBtn.addEventListener('click', async () => {
  const d = currentSavedDoc();
  if (!d) { setStatus('Save this audit first, then you can mark it emailed', 'err'); return; }
  await toggleEmailSent(d.id, !!d.data().emailSent);
});
markLoggedBtn.addEventListener('click', async () => {
  const d = currentSavedDoc();
  if (!d) { setStatus('Save this audit first, then you can mark it logged', 'err'); return; }
  await toggleLoggedInQA(d.id, !!d.data().loggedInQA);
});
setInterval(refreshMarkButtons, 400);

/* ---------------- Init ---------------- */
const existingDraft = loadDraft();
if (existingDraft) {
  currentAuditId = existingDraft.currentAuditId || null;
  rows = Array.isArray(existingDraft.rows) && existingDraft.rows.length ? existingDraft.rows : [blankRow()];
  renderRowEditors();
  headerFields.forEach(id => {
    if (id === 'evaluator') return; // handled by applyEvaluatorLockState below
    if (id in existingDraft) document.getElementById(id).value = existingDraft[id] || '';
  });
  applyEvaluatorLockState();
} else {
  renderRowEditors();
  applyEvaluatorLockState();
}

// Evaluation date defaults to today whenever it's blank — whether this is a brand-new
// session or a restored draft that never had a date filled in.
if (!val('evalDate')) {
  document.getElementById('evalDate').value = todayFormatted();
  saveDraft();
}
render();
