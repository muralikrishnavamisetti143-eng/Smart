from app.modules.payroll import allowances, bank, config, fnf, loans, runs_router

routers = [config.router, runs_router.router, loans.router, bank.router, allowances.router, fnf.router]
