import { Router } from 'express';
import db from '../db.js';
import { OPENROUTER_API_KEY } from '../config/env.js';
import { loadAuthenticatedUser } from '../middleware/auth.js';
import { buildAssistantReply, createOpenRouterClient } from '../services/assistant.js';

const router = Router();
const openRouter = createOpenRouterClient({ apiKey: OPENROUTER_API_KEY });

router.post('/chat', loadAuthenticatedUser, async (req, res, next) => {
  const { message } = req.body || {};
  if (typeof message !== 'string' || !message.trim() || message.trim().length > 500) {
    return res.status(400).json({ message: 'Enter a question of 1–500 characters.' });
  }

  try {
    const isStaff = ['super_admin', 'scc_officer', 'viewer'].includes(req.user.role);
    const scope = isStaff ? '' : ' AND c.user_id = ?';
    const scopeParams = isStaff ? [] : [req.user.id];
    const [statsRows] = await db.execute(
      `SELECT COUNT(*) AS total,
        SUM(status IN ('submitted', 'open', 'acknowledged', 'reopened', 'in_progress')) AS inProgress,
        SUM(status IN ('resolved', 'confirmed_resolved')) AS resolved
       FROM complaints c WHERE c.deleted_at IS NULL${scope}`,
      scopeParams,
    );
    const [categoryRows] = await db.execute(
      `SELECT c.type AS name, COUNT(*) AS value
       FROM complaints c WHERE c.deleted_at IS NULL${scope}
       GROUP BY c.type`,
      scopeParams,
    );
    const [wardRows] = await db.execute(
      `SELECT c.ward AS name, COUNT(*) AS value
       FROM complaints c WHERE c.deleted_at IS NULL${scope} AND c.ward IS NOT NULL
       GROUP BY c.ward`,
      scopeParams,
    );
    const [statusRows] = await db.execute(
      `SELECT c.status AS name, COUNT(*) AS value
       FROM complaints c WHERE c.deleted_at IS NULL${scope}
       GROUP BY c.status`,
      scopeParams,
    );

    const queryTerms = message.trim().split(/\s+/)
      .map((term) => term.replace(/[^\p{L}\p{N}-]/gu, ''))
      .filter((term) => term.length >= 3)
      .slice(0, 8);
    const conditions = [];
    const searchParams = [];
    for (const term of queryTerms) {
      const pattern = `%${term}%`;
      conditions.push('(c.report_code LIKE ? OR c.type LIKE ? OR c.ward LIKE ? OR c.description LIKE ?)');
      searchParams.push(pattern, pattern, pattern, pattern);
    }
    const matchCondition = conditions.length ? ` AND (${conditions.join(' OR ')})` : '';
    const [reports] = await db.execute(
      `SELECT c.report_code, c.type, c.ward, c.status, c.public_response
       FROM complaints c WHERE c.deleted_at IS NULL${scope}${matchCondition}
       ORDER BY c.created_at DESC LIMIT 5`,
      [...scopeParams, ...searchParams],
    );
    const statRow = statsRows[0];
    const context = {
      stats: {
        total: Number(statRow.total || 0),
        inProgress: Number(statRow.inProgress || 0),
        resolved: Number(statRow.resolved || 0),
      },
      categories: categoryRows.map((row) => ({ name: row.name, value: Number(row.value) })),
      wards: wardRows.map((row) => ({ name: row.name, value: Number(row.value) })),
      statuses: statusRows.map((row) => ({ name: row.name, value: Number(row.value) })),
      reports,
    };
    const localReply = buildAssistantReply(message, context);
    const generated = await openRouter.generateReply(message.trim(), context);
    const fallbackNotice = OPENROUTER_API_KEY
      ? 'I can’t reach an OpenRouter free model right now, so this answer uses a local live-data response.'
      : 'This API instance cannot see OPENROUTER_API_KEY. Check the Render web service environment and redeploy; this answer uses a local live-data response.';
    const reply = generated.reply || `${fallbackNotice}\n\n${localReply}`;
    res.json({
      assistant: 'Civic Pulse AI',
      reply,
      ...(generated.model ? { model: generated.model } : {}),
      ...(generated.error ? { fallback: true } : {}),
    });
  } catch (error) {
    next(error);
  }
});

export default router;
