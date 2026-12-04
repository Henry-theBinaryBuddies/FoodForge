async function apiRequest(path, options = {}) {
    const response = await fetch(path, options);

    if (response.status === 204) {
        return null;
    }

    const text = await response.text();
    let data = null;

    try {
        data = text !== "" ? JSON.parse(text) : null;
    } catch {
        const error = new Error("The server returned an unreadable response.");
        error.status = response.status;
        throw error;
    }

    if (!response.ok) {
        let message = data?.error || "The request failed. Please try again.";

        if (Array.isArray(data?.details)) {
            message += ` ${data.details.join(" ")}`;
        }

        const error = new Error(message);
        error.status = response.status;
        throw error;
    }

    return data;
}

export default apiRequest;