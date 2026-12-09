// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#602) : l'exemple (`preview`) de chacun des 14 composants de la galerie, dans
 * l'interface en anglais. C'est l'exemple d'origine d'OpenBot, mot pour mot : la PR 566 a mis le
 * français à côté par `t()`, sans toucher à l'anglais. `galerie-en-francais.test.ts` compare chaque
 * exemple chargé en anglais à cette table ; une fonction de l'exemple (`respond`) n'y est pas.
 */
export const GALERIE_EN_ANGLAIS: Record<string, unknown> = {
  showBarChart: {
    basis: "given",
    title: "Revenue by team",
    caption: "Sales leads, and Engineering is closing the gap.",
    points: [
      { label: "Sales", value: 120 },
      { label: "Engineering", value: 80 },
      { label: "Support", value: 45 },
    ],
  },
  showPieChart: {
    basis: "given",
    title: "Where the month went",
    points: [
      { label: "Build", value: 48 },
      { label: "Support", value: 26 },
      { label: "Meetings", value: 26 },
    ],
  },
  showLineChart: {
    basis: "given",
    title: "Signups",
    caption: "Six weeks, one release.",
    labels: ["W1", "W2", "W3", "W4", "W5", "W6"],
    series: [{ name: "Signups", values: [120, 180, 160, 240, 300, 420] }],
  },
  showAreaChart: {
    basis: "given",
    title: "Storage used",
    caption: "Growing steadily since the migration.",
    labels: ["Jan", "Feb", "Mar", "Apr", "May"],
    series: [{ name: "TB", values: [12, 19, 26, 31, 44] }],
  },
  showProgress: {
    basis: "given",
    title: "Migration to the new runtime",
    caption: "Two services left.",
    points: [
      { label: "Services moved", value: 18, target: 20 },
      { label: "Tests ported", value: 240, target: 240 },
    ],
  },
  askApproval: {
    status: "executing",
    args: {
      title: "Refund this order?",
      summary:
        "The customer was charged twice for the same order and the second charge has not settled.",
      details: [
        { label: "Amount", value: "$128.40" },
        { label: "Customer", value: "Northwind Traders" },
        { label: "Order", value: "2043" },
      ],
      approveLabel: "Refund",
    },
  },
  askChoice: {
    status: "executing",
    args: {
      title: "Which environment should this go to?",
      summary: "The build is green and nothing else is queued.",
      options: [
        {
          id: "staging",
          label: "Staging",
          description: "Safe, and reversible",
        },
        {
          id: "production",
          label: "Production",
          description: "Live customers",
        },
      ],
    },
  },
  showRecord: {
    title: "Invoice 2043",
    subtitle: "Northwind Traders",
    status: "Approved",
    fields: [
      { label: "Amount", value: "$4,280.00" },
      { label: "Raised", value: "12 March" },
      { label: "Owner", value: "Priya Raman" },
    ],
  },
  showMetrics: {
    title: "This month",
    metrics: [
      {
        label: "Revenue",
        value: "$412k",
        change: "+12% on last month",
        changeTone: "positive",
      },
      { label: "Open deals", value: "38" },
      {
        label: "Churn",
        value: "1.4%",
        change: "+0.3pt",
        changeTone: "caution",
      },
    ],
  },
  showChecklist: {
    title: "Before the release",
    items: [
      { text: "Migrations applied", done: true },
      { text: "Changelog written", done: true },
      { text: "Load test", done: false, note: "Waiting on staging" },
    ],
  },
  showNotice: {
    title: "Certificate expires in 30 days",
    body: "The checkout certificate has an owner now, and this is the first of the new alerts.",
    tone: "caution",
    points: ["Owner: Platform", "Renews automatically once approved"],
  },
  showQuote: {
    quote:
      "Meals under $75 need no receipt. Anything above needs one, and anything above $500 needs your manager before you spend it.",
    attribution: "the expense policy",
    context: "Last changed in March.",
  },
  showTable: {
    title: "Team capacity",
    caption: "Three teams, one shared launch. Hours available this week.",
    columns: ["Team", "Available hours", "Focus"],
    rows: [
      { cells: ["Product", 24, "Customer onboarding"] },
      { cells: ["Engineering", 72, "Release readiness"] },
      { cells: ["Design", 18, "Workspace polish"] },
    ],
  },
  askForm: {
    status: "executing",
    args: {
      title: "Plan your next project",
      description: "Provide a few details to help prepare your first draft.",
      fields: [
        { id: "team", label: "Team name", type: "text", required: true },
        { id: "email", label: "Work email", type: "email", required: true },
        {
          id: "priority",
          label: "Priority",
          type: "select",
          options: ["This week", "This month", "Exploring"],
        },
        { id: "seats", label: "People involved", type: "number", min: 1 },
        {
          id: "notes",
          label: "What would a good outcome look like?",
          type: "textarea",
        },
      ],
      submitLabel: "Prepare my brief",
    },
  },
};
