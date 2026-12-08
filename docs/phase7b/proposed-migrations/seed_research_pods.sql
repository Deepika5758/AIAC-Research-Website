-- ============================================================================
-- AIAC Research Website — Phase 7B.7B: Idempotent Research Pods Seed Script
-- ============================================================================
-- Source: assets/js/pods-data.js (PODS_DATA)
-- Target: public.pods (defined in backend/migrations/001_initial_schema.sql)
--
-- Safety Properties:
-- - Does NOT create or alter tables, RLS policies, or database grants.
-- - Does NOT overwrite or delete any existing rows in public.pods.
-- - Uses `ON CONFLICT DO NOTHING` so conflicts on any unique key
--   (`slug`, `number`, or `badge`) are safely skipped on repeated runs.
-- ============================================================================

BEGIN;

INSERT INTO public.pods (
    slug,
    number,
    badge,
    name,
    short_focus,
    description,
    icon_svg,
    completed_milestones
)
VALUES
    (
        'pod-01',
        '01',
        'POD 01',
        'Regional NLP & Indic LLMs',
        'Kannada text classification, Indic language models, pseudo-labeling, LoRA fine-tuning, and multilingual NLP.',
        'Conducting applied research on low-resource Indic language tokenization, Kannada sentiment & dialect parsing, cross-lingual pseudo-labeling, and compute-efficient parameter-efficient fine-tuning (PEFT/LoRA) on open weights.',
        '<svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.75" d="M3 5h12M9 3v2m1.048 9.5A18.022 18.022 0 016.412 9m6.088 9h7M11 21l5-10 5 10M12.751 5C11.783 10.77 8.07 15.61 3 18.129"/></svg>',
        2
    ),
    (
        'pod-02',
        '02',
        'POD 02',
        'Edge AI & Vision Systems',
        'Real-time vision systems, traffic intelligence, YOLO models, TensorRT optimization, and edge deployment.',
        'Designing latency-critical perception pipelines, INT8/FP4 quantization schemes, multi-camera telemetry streaming, and embedded acceleration across NVIDIA Jetson and edge micro-architectures.',
        '<svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.75" d="M15 10l4.553-2.276A1 1 0 0121 8.618v6.764a1 1 0 01-1.447.894L15 14M5 18h8a2 2 0 002-2V8a2 2 0 00-2-2H5a2 2 0 00-2 2v8a2 2 0 002 2z"/></svg>',
        1
    ),
    (
        'pod-03',
        '03',
        'POD 03',
        'Agentic AI & Autonomous Loops',
        'Multi-agent reasoning, LangGraph workflows, grounded RAG, orchestration, and autonomous AI systems.',
        'Investigating deterministic control loops, multi-agent consensus protocols, self-healing SQL/code workflows, and tool execution boundaries within unstructured enterprise environments.',
        '<svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.75" d="M13 10V3L4 14h7v7l9-11h-7z"/></svg>',
        3
    ),
    (
        'pod-04',
        '04',
        'POD 04',
        'Healthcare & Bio-Signals',
        'ECG/EEG analysis, time-series anomaly detection, bio-signal intelligence, and healthcare AI research.',
        'Developing robust deep learning models for continuous physiological monitoring, ECG/EEG wave parsing, multimodal clinical signal alignment, and zero-leakage patient data validation.',
        '<svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.75" d="M4.318 6.318a4.5 4.5 0 000 6.364L12 20.364l7.682-7.682a4.5 4.5 0 00-6.364-6.364L12 7.636l-1.318-1.318a4.5 4.5 0 00-6.364 0z"/></svg>',
        1
    ),
    (
        'pod-05',
        '05',
        'POD 05',
        'Secure AI & Model Ethics',
        'Adversarial robustness, fairness, explainability, jailbreak evaluation, AI safety, and responsible AI.',
        'Evaluating model vulnerability to adversarial prompt injections, model extraction, algorithmic bias in hiring/admissions, SHAP explainability bounds, and automated red-teaming benchmarks.',
        '<svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.75" d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z"/></svg>',
        2
    ),
    (
        'pod-06',
        '06',
        'POD 06',
        'Systems, HPC & MLOps',
        'GPU infrastructure, Docker, CI/CD, testbeds, reproducibility, model deployment, and experiment tracking.',
        'Constructing scalable laboratory infrastructure, heterogeneous GPU orchestration, automated regression test harnesses, artifact lineage registries, and continuous benchmark telemetry.',
        '<svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.75" d="M5 12h14M5 12a2 2 0 01-2-2V6a2 2 0 012-2h14a2 2 0 012 2v4a2 2 0 01-2 2M5 12a2 2 0 00-2 2v4a2 2 0 002 2h14a2 2 0 002-2v-4a2 2 0 00-2-2m-2-4h.01M17 16h.01"/></svg>',
        3
    )
ON CONFLICT DO NOTHING;

COMMIT;

-- ============================================================================
-- Read-Only Verification Query (Run After Executing the Seed Above)
-- ============================================================================
-- SELECT id, slug, number, badge, name, completed_milestones, created_at
-- FROM public.pods
-- ORDER BY number ASC;
