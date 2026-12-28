"""Keep the upstream RVC module intact while loading optional features on demand."""
import builtins
import importlib
import importlib.util
import os
from functools import lru_cache
from types import ModuleType


INDEX_WARNING = 'faiss 不可用，已关闭 index 检索。要启用检索，请在设置的 GPU 页修复 RVC 推理包。'


def conversion_error(message):
    detail = str(message)
    prefix = '变声失败：'
    return (detail if detail.startswith(prefix) else prefix + detail)[:400]


def select_index(index_path, index_rate):
    """An index dependency is relevant only if retrieval is actually requested."""
    if not index_path or float(index_rate) == 0 or not os.path.isfile(index_path):
        return '', []
    try:
        if not callable(importlib.import_module('faiss').read_index):
            return '', [INDEX_WARNING]
    except (ImportError, AttributeError, OSError, RuntimeError, ValueError):
        return '', [INDEX_WARNING]
    return index_path, []


class _OptionalModule(ModuleType):
    def __getattr__(self, key):
        if key.startswith('__'):
            raise AttributeError(key)
        try:
            return getattr(importlib.import_module(self.__name__), key)
        except (ImportError, AttributeError, OSError, RuntimeError, ValueError) as exc:
            if self.__name__ == 'parselmouth':
                raise RuntimeError('PM 需要 parselmouth，请改用 RMVPE 或在设置的 GPU 页修复 RVC 推理包。') from exc
            raise


def _pipeline_import(name, globals=None, locals=None, fromlist=(), level=0):
    if not level and not fromlist and name in ('faiss', 'parselmouth'):
        return _OptionalModule(name)
    if not level and name == 'infer.hubert':
        # HuBERT uses audio only. In the desktop RVC worker, CUDA torch can
        # shadow CPU torch while the bundled CPU torchvision is still visible.
        # Transformers 4.57 then imports torchvision::nms from image_utils
        # during HuBERT initialization and reports an unrelated missing model.
        from transformers.utils import import_utils
        if getattr(import_utils, '_torchvision_available', False):
            available = import_utils._torchvision_available
            try:
                import_utils._torchvision_available = False
                return builtins.__import__(name, globals, locals, fromlist, level)
            finally:
                import_utils._torchvision_available = available
    return builtins.__import__(name, globals, locals, fromlist, level)


@lru_cache(maxsize=1)
def pipeline_class():
    # Upstream imports both libraries unconditionally but only uses them in
    # the index and PM branches. Scope lazy imports to that file alone. No
    # process-wide import hooks or replacement entries in sys.modules.
    filename = os.path.join(os.path.dirname(__file__), 'vendor', 'rvc', 'infer', 'vc', 'pipeline.py')
    spec = importlib.util.spec_from_file_location('infer.vc.pipeline', filename)
    module = importlib.util.module_from_spec(spec)
    module.__builtins__ = dict(vars(builtins), __import__=_pipeline_import)
    spec.loader.exec_module(module)
    return module.Pipeline
