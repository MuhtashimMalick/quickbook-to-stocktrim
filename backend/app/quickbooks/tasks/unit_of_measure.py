from .base import QuerySpec, QueryTask


class UnitOfMeasureSetsTask(QueryTask):
    job_type = "unit_of_measure_sets"
    # a list query without iterator support; a company file without units answers "unsupported" or "nothing found"
    specs = [QuerySpec("UnitOfMeasureSet", paginate=False, active_status="All")]
