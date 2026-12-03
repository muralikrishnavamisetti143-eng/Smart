from app.modules.recruitment import offers, onboarding, pipeline, portal, postings, reports, requisitions, views

routers = [requisitions.router, postings.router, pipeline.router, offers.router, onboarding.router, reports.router,
           portal.router, views.router]
