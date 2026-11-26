# HookLens — Engineering Decisions

This document records important technical and architectural decisions made during development.

## 001 — Project Direction

**Status:** Accepted

Build a webhook inspection, debugging, and replay platform.

**Reason:** Provides practical backend engineering experience beyond a conventional CRUD application.

## 002 — Repository Structure

**Status:** Accepted

Use a single repository containing separate frontend, backend, and documentation directories.

**Reason:** Keeps the project organized while maintaining simple development and version control.

## 003 — Initial Technology Direction

**Status:** Proposed

- React + Vite for frontend
- Node.js + Express for backend
- PostgreSQL for database
- Prisma as ORM
- Tailwind CSS for styling

**Reason:** These technologies provide a suitable foundation for the project's requirements.

## 004 — Focused MVP

**Status:** Accepted

Do not introduce Redis, BullMQ, background workers, or advanced retry infrastructure during the initial MVP.

**Reason:** Prioritize a working end-to-end application before adding complexity.

## 005 — Learning Through Implementation

**Status:** Accepted

Build in small steps and understand the underlying concepts instead of blindly copying large code blocks.

**Reason:** The project should demonstrate both implementation skills and an understanding of backend engineering concepts.

## Future Decisions

New architectural, technical, and scope decisions will be recorded here as the project evolves.