from app.modules.payroll import allowances, bank, batches, bonuses, config, emp_settings, fnf, loans, runs_router

routers = [config.router, runs_router.router, batches.router, loans.router, bank.router, allowances.router, fnf.router,
           emp_settings.router, bonuses.router]
