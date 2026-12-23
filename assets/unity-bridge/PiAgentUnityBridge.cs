using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using System.Text.RegularExpressions;
using UnityEditor;
using UnityEditor.SceneManagement;
using UnityEngine;
using UnityEngine.SceneManagement;

namespace PiAgent
{
    [Serializable]
    public class PiAgentUnityRequest
    {
        public string action;
        public string scene;
        public string primitive;
        public string name;
        public float[] position;
        public float[] scale;
    }

    [Serializable]
    public class PiAgentUnityObject
    {
        public string name;
        public string type;
        public float[] position;
        public float[] scale;
    }

    [Serializable]
    public class PiAgentUnityResponse
    {
        public bool ok;
        public string code;
        public string message;
        public string action;
        public string scene;
        public string objectName;
        public string objectType;
        public float[] position;
        public float[] scale;
        public PiAgentUnityObject[] objects;
    }

    public class PiAgentBridgeException : Exception
    {
        public string Code { get; private set; }

        public PiAgentBridgeException(string code, string message) : base(message)
        {
            Code = code;
        }
    }

    public static class UnityBridge
    {
        private static readonly Regex NamePattern = new Regex("^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$", RegexOptions.CultureInvariant);

        private static string Argument(string name)
        {
            string[] args = Environment.GetCommandLineArgs();
            for (int index = 0; index < args.Length - 1; index++)
            {
                if (string.Equals(args[index], name, StringComparison.Ordinal)) return args[index + 1];
            }
            return null;
        }

        private static void WriteResponse(string path, PiAgentUnityResponse response)
        {
            if (string.IsNullOrEmpty(path)) return;
            File.WriteAllText(path, JsonUtility.ToJson(response, true), new UTF8Encoding(false));
        }

        private static void SafeWriteResponse(string path, string code, string message)
        {
            try
            {
                WriteResponse(path, new PiAgentUnityResponse { ok = false, code = code, message = message });
            }
            catch
            {
            }
        }

        public static void Run()
        {
            string responsePath = null;
            try
            {
                string requestPath = Argument("-piAgentRequest");
                responsePath = Argument("-piAgentResponse");
                if (string.IsNullOrEmpty(requestPath) || string.IsNullOrEmpty(responsePath) || !File.Exists(requestPath))
                {
                    throw new PiAgentBridgeException("invalid_arguments", "Both -piAgentRequest and -piAgentResponse are required.");
                }
                PiAgentUnityRequest request = JsonUtility.FromJson<PiAgentUnityRequest>(File.ReadAllText(requestPath, Encoding.UTF8));
                if (request == null) throw new PiAgentBridgeException("invalid_request", "The bridge request is empty.");
                PiAgentUnityResponse response;
                if (request.action == "inspect_scene") response = InspectScene(request);
                else if (request.action == "create_primitive") response = CreatePrimitive(request);
                else throw new PiAgentBridgeException("invalid_action", "Supported actions are inspect_scene and create_primitive.");
                WriteResponse(responsePath, response);
            }
            catch (PiAgentBridgeException error)
            {
                SafeWriteResponse(responsePath, error.Code, error.Message);
            }
            catch (Exception error)
            {
                SafeWriteResponse(responsePath, "editor_action_failed", error.Message);
            }
        }

        private static string ProjectRoot()
        {
            DirectoryInfo parent = Directory.GetParent(Application.dataPath);
            if (parent == null) throw new PiAgentBridgeException("invalid_project", "The Unity project root cannot be determined.");
            return Path.GetFullPath(parent.FullName);
        }

        private static string ScenePath(string relative, bool mustExist)
        {
            if (string.IsNullOrWhiteSpace(relative) || !relative.StartsWith("Assets/", StringComparison.Ordinal) || !relative.EndsWith(".unity", StringComparison.OrdinalIgnoreCase) || relative.IndexOf('\0') >= 0)
            {
                throw new PiAgentBridgeException("invalid_scene", "A normalized project-relative Assets/.../*.unity scene path is required.");
            }
            string[] segments = relative.Split('/');
            if (segments.Length < 2) throw new PiAgentBridgeException("invalid_scene", "The scene path is incomplete.");
            foreach (string segment in segments)
            {
                if (string.IsNullOrEmpty(segment) || segment == "." || segment == "..") throw new PiAgentBridgeException("invalid_scene", "The scene path contains an unsafe segment.");
            }
            string root = ProjectRoot();
            string assets = Path.GetFullPath(Path.Combine(root, "Assets")) + Path.DirectorySeparatorChar;
            string full = Path.GetFullPath(Path.Combine(root, relative.Replace('/', Path.DirectorySeparatorChar)));
            if (!full.StartsWith(assets, StringComparison.Ordinal)) throw new PiAgentBridgeException("invalid_scene", "The scene must stay inside this project's Assets directory.");
            if (mustExist && !File.Exists(full)) throw new PiAgentBridgeException("invalid_scene", "The requested Unity scene does not exist.");
            return full;
        }

        private static float[] Vector(Vector3 value)
        {
            return new float[] { value.x, value.y, value.z };
        }

        private static void Collect(GameObject item, List<PiAgentUnityObject> output)
        {
            string type = item.GetComponent<MeshRenderer>() != null ? "MESH" : item.GetComponent<Camera>() != null ? "CAMERA" : item.GetComponent<Light>() != null ? "LIGHT" : "GAMEOBJECT";
            output.Add(new PiAgentUnityObject
            {
                name = item.name,
                type = type,
                position = Vector(item.transform.position),
                scale = Vector(item.transform.localScale),
            });
            Transform transform = item.transform;
            for (int index = 0; index < transform.childCount; index++) Collect(transform.GetChild(index).gameObject, output);
        }

        private static PiAgentUnityResponse InspectScene(PiAgentUnityRequest request)
        {
            string full = ScenePath(request.scene, true);
            Scene scene = EditorSceneManager.OpenScene(full, OpenSceneMode.Single);
            if (!scene.IsValid() || !scene.isLoaded) throw new PiAgentBridgeException("editor_action_failed", "Unity could not open the requested scene.");
            List<PiAgentUnityObject> objects = new List<PiAgentUnityObject>();
            foreach (GameObject root in scene.GetRootGameObjects()) Collect(root, objects);
            return new PiAgentUnityResponse { ok = true, action = "inspect_scene", scene = request.scene, objects = objects.ToArray() };
        }

        private static PrimitiveType Primitive(string value)
        {
            switch ((value ?? string.Empty).ToUpperInvariant())
            {
                case "CUBE": return PrimitiveType.Cube;
                case "SPHERE": return PrimitiveType.Sphere;
                case "CAPSULE": return PrimitiveType.Capsule;
                case "CYLINDER": return PrimitiveType.Cylinder;
                case "PLANE": return PrimitiveType.Plane;
                case "QUAD": return PrimitiveType.Quad;
                default: throw new PiAgentBridgeException("invalid_input", "Unsupported primitive type.");
            }
        }

        private static float[] FiniteVector(float[] value, string field, float minimum, float maximum, bool allowMinimum)
        {
            if (value == null || value.Length != 3) throw new PiAgentBridgeException("invalid_input", field + " must contain three finite numbers.");
            foreach (float number in value)
            {
                if (float.IsNaN(number) || float.IsInfinity(number) || number < minimum || number > maximum || (number == minimum && !allowMinimum))
                {
                    throw new PiAgentBridgeException("invalid_input", field + " is outside the allowed range.");
                }
            }
            return value;
        }

        private static bool ContainsName(GameObject item, string name)
        {
            if (item.name == name) return true;
            Transform transform = item.transform;
            for (int index = 0; index < transform.childCount; index++)
            {
                if (ContainsName(transform.GetChild(index).gameObject, name)) return true;
            }
            return false;
        }

        private static PiAgentUnityResponse CreatePrimitive(PiAgentUnityRequest request)
        {
            PrimitiveType primitive = Primitive(request.primitive);
            if (request.name == null || !NamePattern.IsMatch(request.name)) throw new PiAgentBridgeException("invalid_input", "Object name is invalid.");
            float[] position = FiniteVector(request.position, "position", -10000f, 10000f, true);
            float[] scale = FiniteVector(request.scale, "scale", 0f, 1000f, false);
            string full = ScenePath(request.scene, false);
            Scene scene;
            if (File.Exists(full))
            {
                scene = EditorSceneManager.OpenScene(full, OpenSceneMode.Single);
                if (!scene.IsValid() || !scene.isLoaded) throw new PiAgentBridgeException("editor_action_failed", "Unity could not open the target scene.");
            }
            else
            {
                Directory.CreateDirectory(Path.GetDirectoryName(full));
                scene = EditorSceneManager.NewScene(NewSceneSetup.EmptyScene, NewSceneMode.Single);
            }
            foreach (GameObject root in scene.GetRootGameObjects())
            {
                if (ContainsName(root, request.name)) throw new PiAgentBridgeException("object_exists", "An object named '" + request.name + "' already exists in the target scene.");
            }
            GameObject created = GameObject.CreatePrimitive(primitive);
            if (created == null) throw new PiAgentBridgeException("editor_action_failed", "Unity did not create the primitive.");
            created.name = request.name;
            created.transform.position = new Vector3(position[0], position[1], position[2]);
            created.transform.localScale = new Vector3(scale[0], scale[1], scale[2]);
            EditorSceneManager.MarkSceneDirty(scene);
            bool saved = EditorSceneManager.SaveScene(scene, full);
            if (!saved) throw new PiAgentBridgeException("editor_action_failed", "Unity did not save the modified scene.");
            return new PiAgentUnityResponse
            {
                ok = true,
                action = "create_primitive",
                scene = request.scene,
                objectName = created.name,
                objectType = request.primitive.ToUpperInvariant(),
                position = Vector(created.transform.position),
                scale = Vector(created.transform.localScale),
            };
        }
    }
}
