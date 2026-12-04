ARG OLLAMA_BASE=ollama/ollama:0.33.0
FROM ${OLLAMA_BASE}
USER root
ENV OLLAMA_HOST=0.0.0.0:11434 \
    OLLAMA_MODELS=/opt/ollama/models \
    OLLAMA_CONTEXT_LENGTH=2048 \
    OLLAMA_NUM_PARALLEL=1 \
    HOME=/home/ollama
RUN useradd --uid 10001 --create-home ollama && \
    mkdir -p /opt/ollama/models && \
    chown -R 10001:10001 /opt/ollama /home/ollama
COPY bake-models.sh /usr/local/bin/bake-models.sh
RUN chmod 0755 /usr/local/bin/bake-models.sh
USER 10001:10001
ARG MODELS="qwen2.5:0.5b smollm2:360m-instruct-q4_0 smollm2:135m-instruct-q4_0"
RUN /usr/local/bin/bake-models.sh ${MODELS}
EXPOSE 11434
ENTRYPOINT ["/bin/ollama"]
CMD ["serve"]
