from .base import QuerySpec, QueryTask


class PurchaseOrdersTask(QueryTask):
    job_type = "purchase_orders"
    specs = [QuerySpec("PurchaseOrder", extra={"IncludeLineItems": True})]
