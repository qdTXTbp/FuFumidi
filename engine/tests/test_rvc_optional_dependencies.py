"""Dependency policy tests with import doubles. No models or audio are opened."""
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from rvc import optional


class OptionalDependencies(unittest.TestCase):
    def test_index_off_does_not_import_faiss(self):
        with patch.object(optional.importlib, 'import_module') as load:
            self.assertEqual(optional.select_index('', 0.8), ('', []))
            self.assertEqual(optional.select_index('voice.index', 0), ('', []))
            with patch.object(optional.os.path, 'isfile', return_value=False):
                self.assertEqual(optional.select_index('missing.index', 1), ('', []))
            load.assert_not_called()

    def test_existing_index_warns_only_on_failed_retrieval_dependency(self):
        with patch.object(optional.os.path, 'isfile', return_value=True):
            for exc in (ModuleNotFoundError('faiss'), OSError('DLL'), ValueError('ABI')):
                with patch.object(optional.importlib, 'import_module', side_effect=exc):
                    path, warnings = optional.select_index('voice.index', .25)
                    self.assertFalse(path)
                    self.assertEqual(warnings, [optional.INDEX_WARNING])
            reader = SimpleNamespace(read_index=lambda name: name)
            with patch.object(optional.importlib, 'import_module', return_value=reader):
                self.assertEqual(optional.select_index('voice.index', .25), ('voice.index', []))

    def test_pipeline_imports_are_lazy_and_local(self):
        previous = {name: sys.modules.get(name) for name in ('faiss', 'parselmouth')}
        with patch.object(optional.importlib, 'import_module', side_effect=ImportError) as load:
            pm = optional._pipeline_import('parselmouth')
            optional._pipeline_import('faiss')
            self.assertIs(optional._pipeline_import('sys'), sys)
            load.assert_not_called()
            with self.assertRaisesRegex(RuntimeError, 'RMVPE'):
                _ = pm.Sound
            load.assert_called_once_with('parselmouth')
        for name, module in previous.items():
            self.assertIs(sys.modules.get(name), module)

    def test_only_the_adapter_module_gets_lazy_imports(self):
        with tempfile.TemporaryDirectory() as root:
            source = Path(root) / 'vendor' / 'rvc' / 'infer' / 'vc' / 'pipeline.py'
            source.parent.mkdir(parents=True)
            source.write_text('import faiss, parselmouth, sys\n'
                              'class Pipeline:\n'
                              '    normal = sys\n'
                              '    optional = (faiss, parselmouth)\n', encoding='utf8')
            optional.pipeline_class.cache_clear()
            self.addCleanup(optional.pipeline_class.cache_clear)
            with patch.object(optional, '__file__', str(Path(root) / 'optional.py')):
                with patch.object(optional.importlib, 'import_module') as load:
                    result = optional.pipeline_class()
                    load.assert_not_called()
                    self.assertIs(result.normal, sys)
                    self.assertTrue(all(isinstance(m, optional._OptionalModule) for m in result.optional))

    def test_hubert_ignores_optional_image_ops_and_restores_transformers_flag(self):
        real_import = optional.builtins.__import__
        flags = SimpleNamespace(_torchvision_available=True)
        fake = SimpleNamespace(import_utils=flags)
        loaded = SimpleNamespace(extract_hubert_features=object())

        def importing(name, *args, **kwargs):
            if name == 'infer.hubert':
                self.assertFalse(flags._torchvision_available)
                if fail:
                    raise ImportError("missing audio dependency")
                return loaded
            return real_import(name, *args, **kwargs)

        with patch.dict(sys.modules, {'transformers.utils': fake}):
            with patch('builtins.__import__', side_effect=importing):
                fail = False
                self.assertIs(optional._pipeline_import('infer.hubert'), loaded)
                self.assertTrue(flags._torchvision_available)
                fail = True
                with self.assertRaisesRegex(ImportError, "missing audio dependency"):
                    optional._pipeline_import('infer.hubert')
                self.assertTrue(flags._torchvision_available)
                # Older transformers releases can lack this private flag.
                del flags._torchvision_available
                with patch('builtins.__import__',
                           side_effect=lambda n, *a, **kw: loaded if n == 'infer.hubert' else real_import(n, *a, **kw)):
                    self.assertIs(optional._pipeline_import('infer.hubert'), loaded)
                    self.assertFalse(hasattr(flags, '_torchvision_available'))
                self.assertIs(optional._pipeline_import('sys'), sys)

    def test_error_gets_a_single_prefix_across_processes(self):
        once = optional.conversion_error(RuntimeError('缺少依赖'))
        self.assertEqual(once, '变声失败：缺少依赖')
        self.assertEqual(optional.conversion_error(once), once)
        self.assertLessEqual(len(optional.conversion_error('x' * 900)), 400)


if __name__ == '__main__':
    unittest.main()
