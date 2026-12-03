from app.modules.performance import appraisals, cycles, goals, outcomes, probation, reports, training, views

routers = [views.router, cycles.router, goals.router, appraisals.router, outcomes.router, probation.router,
           training.router, reports.router]
