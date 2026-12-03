from .assemblies import AssembliesTask
from .base import JobTask
from .customers import CustomersTask
from .items import ItemsTask, OtherItemsTask
from .po_writeback import StockTrimPOAddTask, StockTrimPOAdoptTask, StockTrimPODeleteTask, StockTrimPOGetTask
from .purchase_orders import PurchaseOrdersTask
from .sales_orders import SalesOrdersTask
from .sites import SitesTask
from .unit_of_measure import UnitOfMeasureSetsTask
from .vendors import VendorsTask

READ_TASKS: list[type[JobTask]] = [CustomersTask, VendorsTask, ItemsTask, OtherItemsTask, AssembliesTask, SitesTask, SalesOrdersTask, PurchaseOrdersTask,
                                  UnitOfMeasureSetsTask]  # last: an optional read never holds up the others
READ_JOB_TYPES = [t.job_type for t in READ_TASKS]
WRITE_JOB_TYPES = {StockTrimPOAddTask.job_type, StockTrimPODeleteTask.job_type}
# re-queued after a restart: only the add (it looks the order up first). An interrupted delete is run again by a person.
REQUEUE_JOB_TYPES = {StockTrimPOAddTask.job_type}
JOB_TYPES: dict[str, type[JobTask]] = {t.job_type: t for t in [*READ_TASKS, StockTrimPOAddTask, StockTrimPOGetTask, StockTrimPODeleteTask, StockTrimPOAdoptTask]}

# job type -> QB entity names stored in qb_records
ENTITY_ALIASES: dict[str, tuple[str, ...]] = {
    "customers": ("Customer",),
    "vendors": ("Vendor",),
    "items": ("ItemInventory",),
    "other_items": ("ItemNonInventory", "ItemService", "ItemOtherCharge"),
    "assemblies": ("ItemInventoryAssembly",),
    "sites": ("InventorySite", "ItemSites"),
    "sales_orders": ("SalesOrder",),
    "purchase_orders": ("PurchaseOrder",),
    "unit_of_measure_sets": ("UnitOfMeasureSet",),
}
