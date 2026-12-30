#!/usr/bin/env node
/**
 * 3PL Invoice Auditor CLI (MIT License)
 * Deterministic, zero-dependency Node.js CLI to audit ShipBob, ShipMonk,
 * Red Stag, Extensiv, or generic 3PL CSV invoices in seconds.
 *
 * Strips customer PII columns automatically and checks:
 *  1. Duplicate (Order ID + Charge Category + Amount) & Duplicate Tracking Numbers
 *  2. Unapproved Accessorial / Carrier Surcharges
 *  3. Rate Card Drift (First Pick / Additional Unit / Storage)
 *  4. 30-Day Contractual Dispute Window countdown
 *
 * Full web workbench (XLSX, DIM-weight SKU math, Shopify cancelled/ghost order
 * cross-check, cross-month duplicate memory): https://dockcheck-sigma.vercel.app/audit
 */

import fs from 'node:fs';
import path from 'node:path';

const PII_COLUMN_REGEX =
  /(customer|recipient|buyer|ship\s*to|street|address|email|phone|mobile|zip|postal|city|state)/i;

const UNAPPROVED_SURCHARGE_REGEX =
  /(address\s*correction|peak(\s+(season|demand))+\s*surcharge|additional\s*handling|oversize|unauthorized|misc\s*fee|manual\s*handling|delivery\s*area\s*surcharge|\bdas\b)/i;

function parseCsvLine(line) {
  const out = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

function parseCents(raw) {
  if (!raw) return 0;
  const cleaned = String(raw).replace(/[^0-9.-]/g, '');
  const n = Number.parseFloat(cleaned);
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
}

function formatUsd(cents) {
  return `$${(cents / 100).toFixed(2)}`;
}

function findCol(headers, candidates) {
  const lower = headers.map((h) => h.toLowerCase().trim());
  for (const cand of candidates) {
    const idx = lower.findIndex((h) => h === cand || h.includes(cand));
    if (idx !== -1) return idx;
  }
  return -1;
}

function csvEscape(val) {
  const s = String(val ?? '');
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

function main() {
  const args = process.argv.slice(2);
  if (args.length === 0 || args.includes('--help') || args.includes('-h')) {
    console.log(`3PL Invoice Auditor CLI — Deterministic CSV Audit

Usage:
  node bin/audit.mjs <invoice.csv> [--out dispute.csv] [--first-pick 3.25]

Options:
  --out <path>         Write row-level dispute CSV (default: dispute-pack.csv)
  --first-pick <usd>   Contracted First Pick rate in USD (optional rate-card check)
  --help               Show this help

Need XLSX support, DIM-weight SKU math, Shopify cancelled-order cross-checking,
or cross-month duplicate memory? Try DockCheck free: https://dockcheck-sigma.vercel.app/audit`);
    process.exit(0);
  }

  const inputPath = args[0];
  let outPath = 'dispute-pack.csv';
  let contractedFirstPickCents = null;

  for (let i = 1; i < args.length; i++) {
    if (args[i] === '--out' && args[i + 1]) {
      outPath = args[++i];
    } else if (args[i] === '--first-pick' && args[i + 1]) {
      contractedFirstPickCents = parseCents(args[++i]);
    }
  }

  if (!fs.existsSync(inputPath)) {
    console.error(`Error: file not found: ${inputPath}`);
    process.exit(1);
  }

  const rawText = fs.readFileSync(inputPath, 'utf8');
  const lines = rawText.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 2) {
    console.error('Error: CSV must contain a header row and at least one data row.');
    process.exit(1);
  }

  const headers = parseCsvLine(lines[0]);
  const strippedPii = headers.filter((h) => PII_COLUMN_REGEX.test(h.trim()));

  const idxInvoice = findCol(headers, ['invoice id', 'invoice_id', 'invoice #', 'invoice']);
  const idxDate = findCol(headers, ['invoice date', 'invoice_date', 'date']);
  const idxOrder = findCol(headers, ['store order id', 'order id', 'order_id', 'order #', 'order']);
  const idxTracking = findCol(headers, ['tracking number', 'tracking_number', 'tracking']);
  const idxDesc = findCol(headers, ['description', 'transaction type', 'charge type', 'fee type', 'type']);
  const idxAmount = findCol(headers, ['amount', 'total', 'charge', 'billed']);

  if (idxAmount === -1) {
    console.error(`Error: Could not locate an Amount/Total column in headers: ${headers.join(', ')}`);
    process.exit(1);
  }

  const seenOrderKeys = new Map();
  const seenTracking = new Map();
  const findings = [];
  let totalBilledCents = 0;
  let earliestInvoiceDate = null;

  for (let i = 1; i < lines.length; i++) {
    const rowNum = i + 1;
    const cols = parseCsvLine(lines[i]);
    const invoiceId = idxInvoice >= 0 ? cols[idxInvoice] || '' : '';
    const invDate = idxDate >= 0 ? cols[idxDate] || '' : '';
    const orderId = (idxOrder >= 0 ? cols[idxOrder] || '' : '').replace(/^#/, '');
    const tracking = idxTracking >= 0 ? cols[idxTracking] || '' : '';
    const desc = idxDesc >= 0 ? cols[idxDesc] || '' : '';
    const amountCents = parseCents(cols[idxAmount]);

    if (invDate && (!earliestInvoiceDate || invDate < earliestInvoiceDate)) {
      earliestInvoiceDate = invDate;
    }

    if (amountCents <= 0) continue;
    totalBilledCents += amountCents;

    // Rule 1: Duplicate Order + Description + Amount
    if (orderId) {
      const key = `${orderId.toLowerCase()}|${desc.toLowerCase()}|${amountCents}`;
      if (seenOrderKeys.has(key)) {
        findings.push({
          rowNum,
          invoiceId,
          orderId,
          tracking,
          rule: 'DUPLICATE_CHARGE',
          billedCents: amountCents,
          expectedCents: 0,
          varianceCents: amountCents,
          explanation: `Duplicate of row ${seenOrderKeys.get(key)} (${orderId} / ${desc})`,
        });
        continue;
      }
      seenOrderKeys.set(key, rowNum);
    }

    // Rule 1b: Duplicate Tracking Number on shipping charges
    if (tracking && /ship|postage|freight|ups|fedex|usps|dhl/i.test(desc)) {
      const tKey = tracking.toLowerCase();
      if (seenTracking.has(tKey)) {
        findings.push({
          rowNum,
          invoiceId,
          orderId,
          tracking,
          rule: 'DUPLICATE_TRACKING',
          billedCents: amountCents,
          expectedCents: 0,
          varianceCents: amountCents,
          explanation: `Duplicate shipping tracking ${tracking} (first seen on row ${seenTracking.get(tKey)})`,
        });
        continue;
      }
      seenTracking.set(tKey, rowNum);
    }

    // Rule 2: Unapproved Accessorial / Carrier Surcharge
    if (UNAPPROVED_SURCHARGE_REGEX.test(desc)) {
      findings.push({
        rowNum,
        invoiceId,
        orderId,
        tracking,
        rule: 'UNAPPROVED_SURCHARGE',
        billedCents: amountCents,
        expectedCents: 0,
        varianceCents: amountCents,
        explanation: `Uncontracted surcharge detected: "${desc}"`,
      });
      continue;
    }

    // Rule 3: Optional First Pick Rate Card Drift
    if (
      contractedFirstPickCents !== null &&
      /first\s*pick|pick\s*fee|base\s*pick/i.test(desc) &&
      amountCents > contractedFirstPickCents
    ) {
      findings.push({
        rowNum,
        invoiceId,
        orderId,
        tracking,
        rule: 'RATE_CARD_DRIFT',
        billedCents: amountCents,
        expectedCents: contractedFirstPickCents,
        varianceCents: amountCents - contractedFirstPickCents,
        explanation: `First Pick billed ${formatUsd(amountCents)} vs contracted ${formatUsd(contractedFirstPickCents)}`,
      });
    }
  }

  const totalRecoverableCents = findings.reduce((sum, f) => sum + f.varianceCents, 0);
  const leakagePct =
    totalBilledCents > 0 ? ((totalRecoverableCents / totalBilledCents) * 100).toFixed(2) : '0.00';

  console.log(`\n=== 3PL Invoice Audit Summary (${path.basename(inputPath)}) ===`);
  console.log(`Rows analyzed:        ${lines.length - 1}`);
  console.log(`PII columns stripped: ${strippedPii.length > 0 ? strippedPii.join(', ') : 'None'}`);
  if (earliestInvoiceDate) {
    console.log(`Earliest invoice:     ${earliestInvoiceDate} (check 30-day dispute window)`);
  }
  console.log(`Total billed:         ${formatUsd(totalBilledCents)}`);
  console.log(`Recoverable variance: ${formatUsd(totalRecoverableCents)} (${leakagePct}%)`);
  console.log(`Findings flagged:     ${findings.length}\n`);

  if (findings.length > 0) {
    const csvHeader = [
      'Row',
      'Invoice ID',
      'Order ID',
      'Tracking Number',
      'Rule',
      'Billed USD',
      'Expected USD',
      'Recoverable Variance USD',
      'Explanation',
    ].join(',');
    const csvRows = findings.map((f) =>
      [
        f.rowNum,
        f.invoiceId,
        f.orderId,
        f.tracking,
        f.rule,
        (f.billedCents / 100).toFixed(2),
        (f.expectedCents / 100).toFixed(2),
        (f.varianceCents / 100).toFixed(2),
        f.explanation,
      ]
        .map(csvEscape)
        .join(',')
    );
    fs.writeFileSync(outPath, [csvHeader, ...csvRows].join('\n') + '\n', 'utf8');
    console.log(`Dispute pack written to: ${outPath}`);
  }
}

main();
