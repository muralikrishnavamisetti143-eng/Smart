from app.modules.leave import blackouts, compoff, holidays, requests, router, weekly_offs

# weekly_offs before holidays: "/holidays/weekly-offs" must not be captured by "/holidays/{calendar_id}"
routers = [router.router, requests.router, weekly_offs.router, holidays.router, compoff.router, compoff.enc_router,
           blackouts.router]
