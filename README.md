# Resume Builder

## Run locally

1. Configure environment files:
   - Copy `api/.env.example` to `api/.env`
   - Copy `frontend/.env.example` to `frontend/.env`
2. Start API:
   - `npm --prefix "C:\Users\jk472\Downloads\Resume-Builder-main\Resume-Builder-main\api" install`
   - `npm --prefix "C:\Users\jk472\Downloads\Resume-Builder-main\Resume-Builder-main\api" start`
3. Start frontend:
   - `npm --prefix "C:\Users\jk472\Downloads\Resume-Builder-main\Resume-Builder-main\frontend" install`
   - `npm --prefix "C:\Users\jk472\Downloads\Resume-Builder-main\Resume-Builder-main\frontend" run dev`

## Health checks

- API health: `http://127.0.0.1:4000/api/health`
- DB test: `http://127.0.0.1:4000/api/test`
- Frontend: `http://localhost:5173`

## AI resume workflow

1. Login and fill resume sections in `Create` (personal, objective, experience, education, skills, projects, certifications).
2. Open `Generate` and enter target role prompt (for example: Java Developer, Full Stack Developer, ML Engineer).
3. Generator uses saved profile data + role prompt to produce ATS-focused resume content.
4. If experience is not filled, resume is generated in a fresher/project-focused professional format (no fake experience added).
5. Provider failover: `Gemini -> OpenAI -> deterministic ATS template`.

## Production notes

- Set a strong `JWT_SECRET` in `api/.env`
- Configure at least one AI provider key:
  - Primary: `GEMINI_API_KEY`
  - Backup: `OPEN_AI_API_KEY` (+ optional `OPEN_AI_MODEL`)
- Optional Gemini controls:
  - `GEMINI_MODELS` (comma-separated model preference order)
  - `GEMINI_STRICT=true` to disable OpenAI/template fallback and fail fast when Gemini fails
  - `GEMINI_MAX_MODELS=1` and `GEMINI_RETRY_ATTEMPTS=1` to avoid request bursts/rate-limit storms
  - `GEMINI_SECOND_PASS=false` to skip second AI refinement call per generation
- Resume generation now uses failover order: `Gemini -> OpenAI -> deterministic ATS template`
- Rotate leaked database credentials immediately
- Restrict `FRONTEND_URL` and MongoDB network access in production
- Use HTTPS and a reverse proxy (Nginx/Cloudflare) in deployment
