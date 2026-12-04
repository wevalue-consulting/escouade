// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
// Un enfant qui ne répond jamais. Il s'arrête de lui-même au bout de 15 s, pour ne pas traîner si le
// parent ne le tue pas (c'est précisément ce qu'un mutant du délai vérifie).
setTimeout(() => process.exit(0), 15_000);
