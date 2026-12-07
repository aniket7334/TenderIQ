"use strict";

const { v4: uuidv4 } = require("uuid");
const { pool } = require("../db");
const { AppError } = require("../middleware/errorHandler");

function rowToNote(row) {
  if (!row) return null;
  let content = row.content;
  if (typeof content === "string") {
    try {
      content = JSON.parse(content);
    } catch {
      // keep as string
    }
  }
  return {
    id: row.id,
    tenderId: row.tender_id,
    templateId: row.template_id,
    content,
    htmlContent: row.html_content,
    generatedBy: row.generated_by,
    version: row.version,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    // joined fields
    tenderTitle: row.tender_title !== undefined ? row.tender_title : undefined,
    authorName: row.author_name !== undefined ? row.author_name : undefined,
  };
}

async function listNotes(params = {}) {
  const { search, status, page = 1, page_size = 20 } = params;
  const offset = (page - 1) * page_size;

  let whereClause = "WHERE 1=1";
  const queryParams = [];

  if (search) {
    whereClause += " AND (t.title LIKE ? OR tn.html_content LIKE ?)";
    const searchTerm = `%${search}%`;
    queryParams.push(searchTerm, searchTerm);
  }
  if (status) {
    whereClause += " AND tn.status = ?";
    queryParams.push(status);
  }

  // Count query
  const [countResult] = await pool.query(
    `SELECT COUNT(*) as total
     FROM tender_notes tn
     LEFT JOIN tenders t ON tn.tender_id = t.id
     LEFT JOIN users u ON tn.generated_by = u.id
     ${whereClause}`,
    queryParams
  );
  const total = countResult[0].total;
  const totalPages = Math.ceil(total / page_size);

  // Data query
  const [rows] = await pool.query(
    `SELECT tn.*, t.title AS tender_title, u.full_name AS author_name
     FROM tender_notes tn
     LEFT JOIN tenders t ON tn.tender_id = t.id
     LEFT JOIN users u ON tn.generated_by = u.id
     ${whereClause}
     ORDER BY tn.created_at DESC
     LIMIT ? OFFSET ?`,
    [...queryParams, page_size, offset]
  );

  return {
    items: rows.map(rowToNote),
    total,
    page,
    page_size,
    total_pages: totalPages,
  };
}

async function getNote(noteId) {
  const [rows] = await pool.query(
    `SELECT tn.*, t.title AS tender_title, u.full_name AS author_name
     FROM tender_notes tn
     LEFT JOIN tenders t ON tn.tender_id = t.id
     LEFT JOIN users u ON tn.generated_by = u.id
     WHERE tn.id = ?`,
    [noteId]
  );
  if (rows.length === 0) {
    throw new AppError("Note not found", 404);
  }
  return rowToNote(rows[0]);
}

// (Generate note was removed on 8 Dec 2026 — the tender assessment sheet replaces it)

async function updateNote(noteId, data) {
  // Check existence and get current version
  const [existing] = await pool.query(
    "SELECT * FROM tender_notes WHERE id = ?",
    [noteId]
  );
  if (existing.length === 0) {
    throw new AppError("Note not found", 404);
  }

  const currentVersion = existing[0].version;
  const fields = [];
  const values = [];

  if (data.htmlContent !== undefined || data.html_content !== undefined) {
    fields.push("html_content = ?");
    values.push(data.htmlContent || data.html_content);
  }
  if (data.content !== undefined) {
    fields.push("content = ?");
    // content column has CHECK (json_valid(content)) constraint — must be valid JSON
    if (typeof data.content === "string") {
      try {
        JSON.parse(data.content);
        values.push(data.content); // already valid JSON string
      } catch {
        values.push(JSON.stringify({ text: data.content })); // wrap in JSON
      }
    } else {
      values.push(JSON.stringify(data.content));
    }
  }
  if (data.status !== undefined) {
    fields.push("status = ?");
    values.push(data.status);
  }

  // Always increment version
  fields.push("version = ?");
  values.push(currentVersion + 1);
  fields.push("updated_at = NOW()");

  values.push(noteId);
  await pool.query(
    `UPDATE tender_notes SET ${fields.join(", ")} WHERE id = ?`,
    values
  );

  return getNote(noteId);
}

async function exportNote(noteId, format) {
  const note = await getNote(noteId);
  return { note, format };
}

async function listNotesForTender(tenderId) {
  const [rows] = await pool.query(
    `SELECT tn.*, t.title AS tender_title, u.full_name AS author_name
     FROM tender_notes tn
     LEFT JOIN tenders t ON tn.tender_id = t.id
     LEFT JOIN users u ON tn.generated_by = u.id
     WHERE tn.tender_id = ?
     ORDER BY tn.created_at DESC`,
    [tenderId]
  );
  return rows.map(rowToNote);
}

module.exports = {
  listNotes,
  getNote,
  updateNote,
  exportNote,
  listNotesForTender,
};
